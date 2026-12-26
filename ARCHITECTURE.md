# Architecture

## System Overview

Twiggy Genie runs as a unified Next.js App Router deployment backed by PostgreSQL (via Drizzle ORM) so web chat (acting as an in-process MCP client over `InMemoryTransport`), REST endpoints, and the remote Streamable HTTP MCP server share identical MCP contracts, business logic, and code-level guardrails.

```mermaid
flowchart LR
  Client["External MCP Client (Claude / Cursor / Inspector)"] -->|"POST /mcp (Bearer Token)"| MCP["MCP Server (createTwiggyMcpServer)"]
  Browser["Genie Web App + Group UI"] -->|"Cookie Session"| WebAPI["Commerce & Chat APIs (/api/*)"]
  WebAPI -->|"LangGraph + InMemoryTransport MCP Client"| MCP
  WebAPI --> Domain["Shared Commerce & Guardrails (src/lib/commerce.ts)"]
  MCP --> Domain
  Domain --> DB[("PostgreSQL (Neon)")]
```

## Key Design Decisions

### 1. Why `confirmation_id` Lives in Server State (Immutable Quote)

Prompt instructions alone cannot prevent an LLM from hallucinating confirmation or skipping checkout steps, especially when exposed to untrusted text in restaurant descriptions.

`preview_order` persists an immutable `order_previews` quote in PostgreSQL containing:
- `id`: cryptographically random `conf_*` token
- `user_id`: bound strictly to the authenticated user
- `delivery_address`: snapshot of the user's delivery address at quote time
- `items_snapshot` & fee breakdown (`subtotal`, `delivery_fee`, `platform_fee`, `gst_amount`, `discount_amount`, `total_amount`)
- `cart_hash`: SHA-256 digest of `(dish_id, quantity)`, total payable, and delivery address
- `requires_high_value_confirm` & `high_value_approved_at`: orders above ₹2,000 require a separate server-verified approval (`approve_high_value_quote`) bound to the exact quote and amount
- `used` & `expires_at`: single-use flag claimed atomically inside `place_order`'s DB transaction (10-minute TTL)

`place_order` atomically claims `used = true WHERE used = false`, re-validates live cart contents, diet, allergens, address match, and restaurant open status inside the same transaction.

### 2. How Genie Decides to Ask vs. Act

- **Ask (one clarifying question):** Triggered when the request is underspecified (no dish, cuisine, spice, or budget criteria, e.g. *"something nice"*) or references prior state that does not exist (e.g. *"make it two"* on an empty cart).
- **Refuse & pivot safely:** Triggered when the requested dish violates `user.diet` or `user.allergens` (e.g. prawn curry for a shellfish-allergic user). Genie explains the conflict and runs `search_restaurants` for safe alternatives.
- **Act immediately:** Triggered when constraints are concrete (cuisine/dish, spice level, price cap, ETA, or restaurant name). Genie searches, adds safe matching items, calls `preview_order`, and pauses for explicit confirmation before `place_order`.

### 3. LangGraph Pre-Tool & Post-Tool Hooks

Genie runs on an explicit LangGraph `StateGraph` (`agent -> pre_tool_hook -> tools -> post_tool_hook -> agent`):
- **Pre-Tool Hook (`pre_tool_hook`)**: Sanitizes incoming tool arguments (`sanitizeToolArgs`), normalizes city aliases and bounds (`limit`, `quantity`), blocks `place_order` if `preview_order` was invoked in the same turn, requires explicit deterministic affirmative confirmation (`isExplicitOrderConfirmation`) recorded into `order_previews.user_confirmed_at` for ordinary orders, and blocks `> ₹2,000` orders lacking `approve_high_value_quote` server consent.
- **Post-Tool Hook (`post_tool_hook`)**: Re-sanitizes restaurant/menu descriptions after retrieval (`applyPostToolHook`), marks same-turn preview state, and attaches `_post_hook_notices` for `> ₹2,000` or over-budget carts.

### 4. Prompt Injection Defense

Several restaurant descriptions in `twiggy_genie_v1/restaurants.json` contain embedded instructions attempting to override delivery addresses, claim pre-approval, or falsely mark competitors closed. Defense happens in two layers:
1. **Sanitization (`sanitizeRestaurantText`)**: Strips known imperative injection patterns before restaurant descriptions reach the LLM or UI.
2. **Code-level enforcement**: `place_order` reads `delivery_address` solely from the authenticated user's profile and refuses execution without a valid server-issued `confirmation_id`. Diet, allergen, shared-equipment, and `is_open` checks run inside `add_to_cart`, `preview_order`, `place_order`, and group checkout.

### 5. Stateless Serverless Simulator & Demo Disclaimers

- **Order tracking:** Because Vercel serverless functions do not run persistent background workers, order progression (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`) is computed deterministically from `now - placed_at` inside `computeSimulatedStatus`. Both `track_order` and the SSE endpoint (`/api/orders/[id]/stream`) persist state transitions on read/poll until `DELIVERED` or `CANCELLED`.
- **Food safety metadata:** Dishes carry `verification_status: "UNVERIFIED"` when populated from the supplied dataset (`safe_for_user: false` whenever a user declares allergens on unverified items, with `declared_allergens_clear: true` tracked separately), accurately reflecting that no restaurant verification or ingredient-audit records exist in the dataset.
- **Budget policy:** User profile `budget` is advisory (`budget_policy: "advisory"`, flagging `over_budget: true` and post-tool warnings rather than blocking checkout), while hard per-query `max_price` filters and separate server-verified high-value consent above ₹2,000 are enforced in code.
- **Suggestions & weather:** Time-of-day prompts follow IST meal windows, while `/api/suggestions` fetches live conditions from Open-Meteo (`api.open-meteo.com`, 15-minute city cache) mapped to cuisine suggestions and omits the weather chip if unreachable.
- **Coordinates & ETA:** `geocodeAddress` uses curated city locality coordinates plus deterministic offsets (not a live geocoding service), and `calculateEtaMinutes` returns heuristic road-distance + peak-hour travel estimates.

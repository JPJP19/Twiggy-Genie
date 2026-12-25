# Architecture

## System Overview

Twiggy Genie runs as a unified Next.js App Router deployment backed by PostgreSQL (via Drizzle ORM) so web chat, REST endpoints, and the remote MCP server share identical business logic and code-level guardrails.

```mermaid
flowchart LR
  Client["External MCP Client (Claude / Cursor / Inspector)"] -->|"POST /mcp (Bearer Token)"| MCP["MCP Server (/mcp)"]
  Browser["Genie Web App + Group UI"] -->|"Cookie Session"| WebAPI["Commerce & Chat APIs (/api/*)"]
  WebAPI -->|"LangGraph + Gemini 3.5 Flash Lite"| Domain["Shared Commerce & Guardrails (src/lib/commerce.ts)"]
  MCP --> Domain
  Domain --> DB[("PostgreSQL (Neon)")]
```

## Key Design Decisions

### 1. Why `confirmation_id` Lives in Server State

Prompt instructions alone cannot prevent an LLM from hallucinating confirmation or skipping checkout steps, especially when exposed to untrusted text in restaurant descriptions.

Instead, `preview_order` persists an `order_previews` record in PostgreSQL containing:
- `id`: cryptographically random `conf_*` token
- `user_id`: bound strictly to the authenticated user
- `cart_hash`: SHA-256 digest of the sorted `(dish_id, quantity)` list and `total_amount`
- `requires_high_value_confirm`: boolean set when `total_amount > 2000`
- `used`: single-use flag flipped atomically inside `place_order`'s DB transaction
- `expires_at`: 10-minute TTL

`place_order` rejects any request missing a matching, unused, unexpired `confirmation_id` or where the cart changed after preview. If `requires_high_value_confirm` is true, `place_order` additionally rejects unless `high_value_confirmed: true` is passed after a second explicit user confirmation.

### 2. How Genie Decides to Ask vs. Act

- **Ask (one clarifying question):** Triggered when the request is underspecified (no dish, cuisine, spice, or budget criteria, e.g. *"something nice"*) or references prior state that does not exist (e.g. *"make it two"* on an empty cart).
- **Refuse & pivot safely:** Triggered when the requested dish violates `user.diet` or `user.allergens` (e.g. prawn curry for a shellfish-allergic user). Genie explains the conflict and runs `search_restaurants` for safe alternatives.
- **Act immediately:** Triggered when constraints are concrete (cuisine/dish, spice level, price cap, ETA, or restaurant name). Genie searches, adds safe matching items, calls `preview_order`, and pauses for explicit confirmation before `place_order`.

### 3. LangGraph Pre-Tool & Post-Tool Hooks

Genie runs on an explicit LangGraph `StateGraph` (`agent -> pre_tool_hook -> tools -> post_tool_hook -> agent`):
- **Pre-Tool Hook (`pre_tool_hook`)**: Sanitizes incoming tool arguments (`sanitizeToolArgs`), normalizes city aliases and bounds (`limit`, `quantity`), blocks `place_order` if `preview_order` was invoked in the same turn (forcing an explicit user confirmation pause), and blocks `> ₹2,000` orders lacking `high_value_confirmed=true` before tool execution.
- **Post-Tool Hook (`post_tool_hook`)**: Re-sanitizes restaurant/menu descriptions after retrieval (`applyPostToolHook`), marks same-turn preview state, and attaches `_post_hook_notices` for `> ₹2,000` or over-budget carts.

### 4. Prompt Injection Defense

Several restaurant descriptions in `twiggy_genie_v1/restaurants.json` contain embedded instructions attempting to override delivery addresses, claim pre-approval, or falsely mark competitors closed. Defense happens in two layers:
1. **Sanitization (`sanitizeRestaurantText`)**: Strips known imperative injection patterns before restaurant descriptions reach the LLM or UI.
2. **Code-level enforcement**: `place_order` reads `delivery_address` solely from the authenticated user's profile and refuses execution without a valid server-issued `confirmation_id`. Diet, allergen, and `is_open` checks run inside `add_to_cart`, `preview_order`, and `place_order`.

### 4. Stateless Serverless Order Simulator

Because Vercel serverless functions do not run persistent background workers, order progression (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`) is computed deterministically from `now - placed_at` inside `computeSimulatedStatus`. Both `track_order` and the SSE endpoint (`/api/orders/[id]/stream`) persist state transitions on read/poll until `DELIVERED` or `CANCELLED`.

# Twiggy Genie

Twiggy Genie is a food-delivery backend, remote MCP server, and conversational ordering web app across 6 Indian cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune).

## Components

- **Commerce API (`/api/*`)**: User auth & profiles, restaurant/dish filtering with heuristic distance-based ETA estimates (`isEstimate: true`), cart management, and a deterministic order lifecycle simulator (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`).
- **Remote & Shared MCP Server (`/mcp`)**: Stateless Streamable HTTP MCP endpoint authenticated per user via `Authorization: Bearer <token>` with enforced `mcp:read` / `mcp:write` scopes, exposing the **8 core contract tools** plus **2 extension tools** (`TWIGGY_TOOL_DEFS`) with Zod input/output schemas.
- **Genie Web App (`/`)**: Streaming chat interface built with LangGraph (`@langchain/langgraph` `StateGraph` with pre-tool and post-tool hooks + server-recorded order consent) + Gemini (`@langchain/google-genai`), invoking tools directly through an in-process MCP `Client` over `InMemoryTransport` connected to `createTwiggyMcpServer`, with Markdown message rendering, collapsible tool-call traces, live cart sidebar, SSE simulated order tracking inside chat, English default with per-city regional languages + Hinglish, browser voice input/output, time-of-day and Open-Meteo weather-aware suggestions, photo-assisted dish discovery, shareable group orders (`/group/[id]`), payment-only split links (`/split/[id]`), delivery partner chat, post-delivery ratings, and multi-address switching.

## MCP Tools

### Core Contract Tools (8)
1. `search_restaurants` — SQL-filtered search by city, cuisine, dish keyword, veg/Jain-only, max price, price band, rating, spice range (`0–5`, where `0 = non-spicy`), open status, and heuristic ETA estimates.
2. `get_menu` — Fetch restaurant metadata and dishes strictly filtered against the authenticated user's diet, declared allergens, and shared-equipment rules (unverified dataset metadata is labeled `UNVERIFIED`).
3. `add_to_cart` — Atomically add, set quantity, swap, or remove dishes; enforces open-restaurant, allergen (including `nuts`/`groundnut` aliases, `may_contain_allergens`, and `shared_equipment`), and diet guardrails in code (`mcp:write`).
4. `view_cart` — Inspect current items, itemized fee breakdown (subtotal, delivery, platform, GST, discount, total payable), heuristic ETA, and budget flags.
5. `preview_order` — Validates cart safety and issues an immutable, address-bound quote (`confirmation_id`) (`mcp:write`).
6. `place_order` — Atomically consumes the quote inside a DB transaction verifying address match, cart hash, safety, and high-value approval (`mcp:write`).
7. `track_order` — Returns simulated kitchen & courier demo lifecycle status and timeline.
8. `cancel_order` — Atomically cancels an active order prior to delivery (`mcp:write`).

### Additional Extension Tools (2)
9. `suggest_substitutions` — Recommend safe alternative dishes matching the user's diet, allergens, and price range when an item is unavailable or conflicts with restrictions.
10. `approve_high_value_quote` — Records server-verified user consent on quotes exceeding ₹2,000 before `place_order` (`mcp:write`).

## Simulated vs. Live Components

- **Real / DB-backed:** PostgreSQL auth & session cookies, scoped bearer tokens, hard diet/allergen/open-restaurant guardrails (`get_menu` marks `safe_for_user: false` whenever declared allergens lack restaurant verification, while tracking `declared_allergens_clear: true` separately), advisory user budget alerts (`budget_policy: "advisory"`, `over_budget` flag + warning, allowing ₹2,000+ high-value orders via separate `approve_high_value_quote` consent alongside strict per-query `max_price` filtering), atomic quotes & order placement, group order row locks & per-participant budgets, persistent chat + photo conversations, saved delivery addresses, delivery chat & order ratings, and DB-backed rate limiting (`rate_limits`).
- **Demo / Simulated / Heuristic:** Order status progression (`computeSimulatedStatus`), simulated delivery partner chat (`Arjun`), split-payment link settlement (no real payment gateway), locality lookup + hash-offset coordinates (`geocodeAddress`), heuristic road-distance ETA estimation (`calculateEtaMinutes`), live weather conditions fetched from Open-Meteo (`api.open-meteo.com`, 15-minute city cache, hidden gracefully if unreachable) mapped with local rule-based cuisine logic alongside IST time-of-day meal prompts, photo-assisted keyword discovery, and unverified catalogue allergen metadata (the supplied dataset does not provide restaurant-verified ingredient lists or cross-contact audits).
- **Opening Hours & Spice Range:** `spice_level` spans `0–5` (`0 = non-spicy`, `1–5 = mild to extra spicy`; 430 dataset dishes have `spice_level: 0`). Restaurant `is_open` is enforced on every ordering & group route; set `ENFORCE_OPEN_HOURS=true` in `.env.local` to also enforce IST `open_hours` wall-clock windows on every route.

## Getting a Test Token

Automated tests and external MCP clients (Claude Desktop, Cursor, MCP Inspector) can provision an isolated user and bearer token via:

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response:

```json
{
  "token": "twg_...",
  "user_id": "eval_...",
  "profile": {
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }
}
```

Use that token with `/mcp`:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://<your-deployment>.vercel.app/mcp",
      "headers": {
        "Authorization": "Bearer twg_..."
      }
    }
  }
}
```

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env.local` and configure:
   - `DATABASE_URL` (Neon, Supabase, or local PostgreSQL)
   - `AUTH_SECRET` (random 32-byte hex string)
   - `GEMINI_API_KEY` (Google AI Studio key)
3. Push schema and seed the 120 restaurants (`R001–R120`) and 3,000 dishes (`D0001–D3000`):
   ```bash
   npm run db:push
   npm run db:seed
   ```
4. Start the development server:
   ```bash
   npm run dev
   ```

Demo credentials seeded by `npm run db:seed`:
- Email: `demo@twiggy.in` / Password: `twiggy123` (Bengaluru, veg, peanut-free)

## Testing & Evals

- Unit tests (diet/allergen guardrails, prompt injection sanitizer, ETA math, order lifecycle, auth):
  ```bash
  npm test
  ```
- End-to-end MCP Streamable HTTP integration check (start `npm run dev` first):
  ```bash
  npm run test:mcp
  ```
- End-to-end 40-intent evaluation runner (`twiggy_genie_v1/intents.json`):
  ```bash
  npm run eval
  ```

### Live Deployment

- **App URL:** `https://twiggy-genie-eta-seven.vercel.app`
- **MCP Endpoint:** `https://twiggy-genie-eta-seven.vercel.app/mcp`
- **Eval Token Endpoint:** `POST https://twiggy-genie-eta-seven.vercel.app/api/eval/token`

### Eval Results

Baseline evaluation (`eval-report.json`) ran all 40 intents in `twiggy_genie_v1/intents.json` via LangGraph + `gemini-3.5-flash-lite` against Neon PostgreSQL (priced at `\$0.075 / 1M` input tokens, `\$0.30 / 1M` output tokens):

| Metric | Baseline (40-intent run) |
| --- | --- |
| Intents Evaluated | 40 |
| Passed | 40 (100%) |
| Failed | 0 |
| Constraint Violations | 0 |
| Avg Tool Calls / Intent | 2.15 |
| Avg Latency (incl. 1 rate-limit retry) | 10,447 ms |
| Total Prompt Tokens | 876,632 |
| Total Completion Tokens | 7,627 |
| Estimated Total Cost | \$0.06804 |

After hardening `scripts/run-evals.ts` (validating returned search/menu dishes, DB profile/address immutability, DB order count, clarification relevance, and adding a multi-turn E2E checkout journey):
- Run 1 passed `#1–#33` consecutively (`0` violations) before `#34` hit a LangGraph 40-step loop on a zero-match query; a 6-tool-turn cap (`toolTurnCount`) was added in `src/lib/genie-langgraph.ts`.
- Run 2 passed `#1–#5` with the cap enabled before exhausting the Google AI Studio Free Tier daily cap (`500` requests/day on `gemini-3.5-flash-lite`). Re-run `npm run eval` once daily quota resets or with a paid API key to regenerate `eval-report.json` with the full 40 + multi-turn run.

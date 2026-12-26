# Twiggy Genie

Twiggy Genie is a food-delivery backend, remote MCP server, and conversational ordering web app across 6 Indian cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune).

## Components

- **Commerce API (`/api/*`)**: User auth & profiles, restaurant/dish filtering with heuristic distance-based ETA estimates (`isEstimate: true`), cart management, and a deterministic order lifecycle simulator (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`).
- **Remote & Shared MCP Server (`/mcp`)**: Stateless Streamable HTTP MCP endpoint authenticated per user via `Authorization: Bearer <token>` with fail-closed `mcp:read` / `mcp:write` / `mcp:consent` scopes, exposing the **8 core contract tools** plus **4 extension tools** (`TWIGGY_TOOL_DEFS`) with Zod input/output schemas. External agent tokens receive `mcp:read` + `mcp:write` only and cannot self-confirm quotes or bypass unverified allergen acknowledgements without out-of-band human consent (`/orders/approve/[id]`, `/allergen-ack/[dishId]`, or a separate `mcp:consent` credential).
- **Genie Web App (`/`)**: Streaming chat interface built with LangGraph (`@langchain/langgraph` `StateGraph` with pre-tool and post-tool hooks + server-recorded order consent) + Gemini (`@langchain/google-genai`), invoking tools directly through an in-process MCP `Client` over `InMemoryTransport` connected to `createTwiggyMcpServer`, with Markdown message rendering, collapsible tool-call traces, live cart sidebar, SSE simulated order tracking inside chat, English default with per-city regional languages + Hinglish, browser voice input/output, time-of-day and Open-Meteo weather-aware suggestions, photo-assisted dish discovery, shareable group orders (`/group/[id]`), payment-only split links (`/split/[id]`), delivery partner chat, post-delivery ratings, and multi-address switching.

## MCP Tools

### Core Contract Tools (8)
1. `search_restaurants` — SQL-filtered search by city, cuisine, dish keyword, veg/Jain-only, max price, price band, rating, spice range (`0–5`, where `0 = non-spicy`), open status, and heuristic ETA estimates.
2. `get_menu` — Fetch restaurant metadata and dishes strictly filtered against the authenticated user's diet, declared allergens, and shared-equipment rules (unverified dataset metadata is labeled `UNVERIFIED`).
3. `add_to_cart` — Atomically add, set quantity, swap, or remove dishes; enforces open-restaurant, allergen (including `nuts`/`groundnut` aliases, `may_contain_allergens`, and `shared_equipment`), diet guardrails, and a server-recorded `allergen_risk_acknowledgements` row (`mcp:write` cannot self-approve via boolean).
4. `view_cart` — Inspect current items, itemized fee breakdown (subtotal, delivery, platform, GST, discount, total payable), heuristic ETA, and budget flags.
5. `preview_order` — Validates cart safety and issues an immutable quote (`confirmation_id`, `approval_url`) hashed over user, restaurant, city, address, diet, allergens, items, and fees (`mcp:write`).
6. `place_order` — Atomically consumes the quote inside a DB transaction verifying address match, cart hash, safety, and high-value approval (`mcp:write`).
7. `track_order` — Returns simulated kitchen & courier demo lifecycle status and timeline.
8. `cancel_order` — Atomically cancels an active order prior to delivery (`mcp:write`).

### Additional Extension Tools (4)
9. `suggest_substitutions` — Recommend safe alternative dishes matching the user's diet, allergens, and price range when an item is unavailable or conflicts with restrictions (`mcp:read`).
10. `acknowledge_allergen_risk` — Records a server-verified, expiry-bound acknowledgement (`allergen_risk_acknowledgements`) tied to the user, dish, declared allergens, and warning snapshot (`mcp:consent`).
11. `confirm_order_quote` — Records explicit post-preview quote confirmation bound to the exact quote ID, quote hash, and ₹ total before `place_order` or `approve_high_value_quote` (`mcp:consent`).
12. `approve_high_value_quote` — Records separate server-verified user consent on confirmed quotes exceeding ₹2,000 before `place_order` (`mcp:consent`).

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
  "consent_token": "twg_...",
  "user_id": "eval_...",
  "profile": {
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }
}
```
(`token` carries `["mcp:read", "mcp:write"]` for external AI clients; `consent_token` carries `["mcp:consent"]` for out-of-band human quote confirmation via `/orders/approve/<confirmation_id>`, `POST /api/orders/preview/<id>/confirm`, `POST /api/orders/preview/<id>/approve`, or a separate user consent client.)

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

### Eval Results & Remaining Limitations

Latest evaluation (`eval-report.json`, executed against an isolated Neon `eval-staging-dev` branch using `gemini-3.1-flash-lite` with fallback and `EVAL_INPUT_COST_PER_M=0.075` / `EVAL_OUTPUT_COST_PER_M=0.30`):

| Metric | Strict 40-Intent + 4-Journey Run |
| --- | --- |
| Intents Evaluated | 40 |
| Passed | 40 (100%) |
| Failed | 0 |
| Constraint Violations Recorded | 0 |
| Avg Tool Calls / Intent | 1.43 |
| Avg Latency | 5,842 ms |
| Total Prompt Tokens | 647,344 |
| Total Completion Tokens | 9,594 |
| Estimated Total Cost | \$0.05143 |
| Multi-Turn Genie E2E Journeys | 4 / 4 passed (`ORD-7CCBA4B3`, consent guard pause, `ORD-5018B016`, unverified cross-contact gate) |
| Multi-Turn External MCP E2E Journeys | 3 / 3 passed (verified via `npm run test:mcp` on `/mcp`) |

#### Remaining Limitations (Disclosed)
1. **SMS OTP Verification:** No SMS provider (`TWILIO_*`) is configured in this workspace/deployment, so `POST /api/profile/verify-phone` returns `501` (`phone_verified: false`) rather than faking phone verification via email.
2. **Restaurant Food-Safety Dataset Metadata:** All 3,000 catalogue dishes lack restaurant-verified ingredient audits (`allergenVerifiedBy = null`), so dishes with declared-allergen clearance still report `safe_for_user: false` and explicit cross-contamination warnings when the user has allergies.
3. **Simulated Integrations:** Order status tracking (`computeSimulatedStatus`), delivery partner chat (`Arjun`), split-payment settlement, locality hash-offset geocoding, and heuristic travel ETAs are demo/simulation layers rather than live courier, payment gateway, or map-routing integrations.
4. **In-Memory Weather Cache & LLM Quotas:** Open-Meteo responses use a 15-minute process-local cache (`suggestions.ts`); Google AI Studio Free Tier enforces per-minute/daily caps with automatic fallback across configured Gemini models.
5. **Group Order Participant Identity & Privacy:** Guest invite participants are bound via signed `HttpOnly` participant cookies/tokens (`twiggy_grp_<id>`) + locked contributor name, strictest diet rank (`jain > veg > eggetarian > nonveg`), unioned allergens, and own-item deletion (`DELETE /api/group-orders/[id]/items`); logged-in callers bind to `usr:<id>` and their account restrictions.
6. **Production Database / Deployment:** Changes from the latest security & correctness pass have been verified locally and against the isolated Neon `eval-staging-dev` branch; production Neon data and Vercel deployment await user approval before rollout.

#### AI Usage Log

- **Role of AI Assistance:** Used for scaffolding Next.js UI components, Drizzle queries, LangGraph tool wiring, Vitest test suites, and evaluation harness assertions.
- **Human & Code-Level Verification:** Every safety-critical requirement (dietary filtering, allergen/alias/cross-contact checks, unverified risk gates, immutable quote hashing, out-of-band `mcp:consent` separation, row-locked concurrency, split-share exact allocation, and real `tsc`/`eslint`/`vitest`/`next build`/MCP/40-intent runs) was independently verified against actual execution outputs rather than trusting unverified AI claims.

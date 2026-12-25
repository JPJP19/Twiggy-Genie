# Twiggy Genie

Twiggy Genie is a food-delivery backend, remote MCP server, and conversational ordering web app across 6 Indian cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune).

## Components

- **Commerce API (`/api/*`)**: User auth & profiles, restaurant/dish filtering with Haversine distance-based ETA, cart management, and a deterministic order lifecycle simulator (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`).
- **Remote MCP Server (`/mcp`)**: Stateless Streamable HTTP MCP endpoint authenticated per user via `Authorization: Bearer <token>`, exposing 8 typed tools with Zod input/output schemas.
- **Genie Web App (`/`)**: Streaming chat interface built with LangGraph (`@langchain/langgraph` `StateGraph` with pre-tool and post-tool hooks) + Gemini (`@langchain/google-genai`), Markdown message rendering, collapsible tool-call traces, live cart sidebar, SSE order tracking inside chat, English default with per-city regional languages (Kannada, Tamil, Telugu, Marathi, Hindi) + Hinglish, browser voice input/output, time-of-day meal suggestions, and shareable group orders (`/group/[id]`).

## MCP Tools

1. `search_restaurants` — SQL-filtered search by city, cuisine, dish keyword, veg/Jain-only, max price, price band, rating, spice range, open status, and road-distance ETA (`prep_minutes + traffic-aware travel_minutes`).
2. `get_menu` — Fetch restaurant metadata and dishes strictly filtered against the authenticated user's diet and allergens, including full Food Safety Profiles.
3. `suggest_substitutions` — Recommend safe alternative dishes matching the user's diet, allergens, and price range when an item is unavailable or conflicts with restrictions.
4. `add_to_cart` — Atomically add, set quantity, swap, or remove dishes; enforces open-restaurant, allergen (including cross-contact & `nuts`/`groundnut` variants), and diet guardrails in code.
5. `view_cart` — Inspect current items, itemized fee breakdown (subtotal, delivery, platform, GST, discount, total payable), ETA, and budget flags.
6. `preview_order` — Validates cart safety and issues an immutable, address-bound quote (`confirmation_id`).
7. `approve_high_value_quote` — Records server-verified user consent on quotes exceeding ₹2,000 before `place_order`.
8. `place_order` — Atomically consumes the quote inside a DB transaction verifying address match, cart hash, safety, and high-value approval.
9. `track_order` — Returns simulated kitchen & courier demo lifecycle status and timeline.
10. `cancel_order` — Atomically cancels an active order prior to delivery.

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

Evaluated against all 40 intents in `twiggy_genie_v1/intents.json` end-to-end via LangGraph (`StateGraph` with pre/post tool hooks) + `gemini-3.5-flash-lite` against Neon PostgreSQL (priced at `\$0.075 / 1M` input tokens, `\$0.30 / 1M` output tokens; paced at 7.5s for free-tier 15 RPM):

| Metric | Value |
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

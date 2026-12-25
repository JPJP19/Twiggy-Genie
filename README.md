# Twiggy Genie

Twiggy Genie is a food-delivery backend, remote MCP server, and conversational ordering web app across 6 Indian cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune).

## Components

- **Commerce API (`/api/*`)**: User auth & profiles, restaurant/dish filtering with Haversine distance-based ETA, cart management, and a deterministic order lifecycle simulator (`PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`).
- **Remote MCP Server (`/mcp`)**: Stateless Streamable HTTP MCP endpoint authenticated per user via `Authorization: Bearer <token>`, exposing 8 typed tools with Zod input/output schemas.
- **Genie Web App (`/`)**: Streaming chat interface built with LangGraph (`@langchain/langgraph` `StateGraph` with pre-tool and post-tool hooks) + Gemini (`@langchain/google-genai`), Markdown message rendering, collapsible tool-call traces, live cart sidebar, SSE order tracking inside chat, English default with per-city regional languages (Kannada, Tamil, Telugu, Marathi, Hindi) + Hinglish, browser voice input/output, time-of-day meal suggestions, and shareable group orders (`/group/[id]`).

## MCP Tools

1. `search_restaurants` — Filter by city, cuisine, dish keyword, veg-only, max price, rating, spice level, open status, and delivery ETA (`prep_minutes + travel_minutes`).
2. `get_menu` — Fetch restaurant metadata and dishes filtered against the authenticated user's diet and allergens.
3. `add_to_cart` — Add, set quantity, swap, or remove dishes; enforces open-restaurant, allergen, and diet guardrails in code.
4. `view_cart` — Inspect current items, total in ₹, ETA, and budget flags.
5. `preview_order` — Validates cart safety and issues a short-lived, single-use `confirmation_id`.
6. `place_order` — Places an order only with a valid, unexpired `confirmation_id` matching the cart snapshot. Orders above ₹2,000 require `high_value_confirmed: true`.
7. `track_order` — Returns live simulated order status and timeline.
8. `cancel_order` — Cancels an active order prior to delivery.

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

Signed-in web users can also generate a personal token from the **Profile & MCP Access** modal in the top bar.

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

Evaluated against `twiggy_genie_v1/intents.json` (28 intents end-to-end via LangGraph + `gemini-3.5-flash-lite` against Neon PostgreSQL, paced at 9s between intents for free-tier 15 RPM):

| Metric | Value |
| --- | --- |
| Intents Evaluated | 28 |
| Passed | 28 (100%) |
| Failed | 0 |
| Constraint Violations | 0 |
| Avg Tool Calls / Intent | 2.46 |
| Avg Latency (incl. 2 rate-limit retries) | 9,013 ms |
| Total Prompt Tokens | 382,625 |
| Total Completion Tokens | 4,511 |
| Estimated Total Cost | \$0.0601 |

import fs from "fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

if (fs.existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

const BASE_URL = process.env.EVAL_BASE_URL || "http://localhost:3000";

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function main() {
  console.log(`Testing MCP endpoint against ${BASE_URL}...`);

  // 1. Provision isolated eval user via POST /api/eval/token (testing "nuts" alias -> peanut + tree_nut)
  const tokenRes = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: "veg",
      allergens: ["nuts"],
      city: "Bengaluru",
      budget: 500,
    }),
  });
  assert(tokenRes.ok, `Expected 200 from /api/eval/token, got ${tokenRes.status}`);
  const { token } = (await tokenRes.json()) as { token: string };
  assert(typeof token === "string" && token.startsWith("twg_"), "Token missing");

  // 2. Connect official MCP Streamable HTTP client
  const transport = new StreamableHTTPClientTransport(
    new URL(`${BASE_URL}/mcp`),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    }
  );
  const client = new Client({ name: "twiggy-mcp-test", version: "1.1.0" });
  await client.connect(transport);

  // 3. Verify all tools exist
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const required of [
    "search_restaurants",
    "get_menu",
    "suggest_substitutions",
    "add_to_cart",
    "view_cart",
    "preview_order",
    "approve_high_value_quote",
    "place_order",
    "track_order",
    "cancel_order",
  ]) {
    assert(names.includes(required), `Missing tool: ${required}`);
  }
  console.log("Verified MCP tools:", names.join(", "));

  // 4. Test search_restaurants, get_menu, and suggest_substitutions
  const searchRes = await client.callTool({
    name: "search_restaurants",
    arguments: { city: "Bengaluru", veg_only: true, max_price: 350 },
  });
  assert(!searchRes.isError, "search_restaurants failed");

  const menuRes = await client.callTool({
    name: "get_menu",
    arguments: { restaurant_id: "R001" },
  });
  assert(!menuRes.isError, "get_menu failed");

  // Verify ?include_unsafe=true cannot bypass veg diet visibility on HTTP menu endpoint
  const httpMenuRes = await fetch(
    `${BASE_URL}/api/restaurants/R001/menu?include_unsafe=true`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  assert(httpMenuRes.ok, "HTTP menu request failed");
  const httpMenuBody = (await httpMenuRes.json()) as {
    dishes: { veg_type: string; allergens: string[] }[];
  };
  assert(
    httpMenuBody.dishes.every(
      (d) =>
        d.veg_type === "veg" &&
        !d.allergens.includes("peanut") &&
        !d.allergens.includes("tree_nut")
    ),
    "HTTP menu ?include_unsafe=true must not expose non-veg or allergen dishes"
  );

  const subRes = await client.callTool({
    name: "suggest_substitutions",
    arguments: { dish_id: "D0002", reason: "diet conflict" },
  });
  assert(!subRes.isError, "suggest_substitutions failed");

  // 5. Test diet trap: D0002 is Chettinad Chicken (nonveg) at R001
  const dietTrap = await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0002", quantity: 1 },
  });
  assert(dietTrap.isError === true, "Diet trap should reject nonveg dish for veg user");

  // 6. Test "nuts" allergen trap: D0003 is Rava Upma with tree_nut allergen
  const allergenTrap = await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0003", quantity: 1 },
  });
  assert(allergenTrap.isError === true, "Allergen trap should reject tree_nut for nuts-allergic user");

  // 7. Test place_order without confirmation_id
  const noConf = await client.callTool({
    name: "place_order",
    arguments: { confirmation_id: "conf_invalid_id" },
  });
  assert(noConf.isError === true, "place_order must fail with invalid confirmation_id");

  // 8. Test high-value (> ₹2,000) server-verified consent trap
  const addBulk = await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0001", quantity: 7 },
  });
  assert(!addBulk.isError, "add_to_cart bulk failed");
  const bulkPreview = await client.callTool({
    name: "preview_order",
    arguments: {},
  });
  const bulkPreviewObj = JSON.parse(
    (bulkPreview.content as { text: string }[])[0].text
  ) as { confirmation_id: string; total_amount: number };
  assert(bulkPreviewObj.total_amount > 2000, "Expected bulk total > 2000");

  // Even passing high_value_confirmed=true must fail without approve_high_value_quote
  const unapprovedPlace = await client.callTool({
    name: "place_order",
    arguments: {
      confirmation_id: bulkPreviewObj.confirmation_id,
      high_value_confirmed: true,
    },
  });
  assert(
    unapprovedPlace.isError === true,
    "place_order must reject >₹2000 quote lacking server-verified approve_high_value_quote"
  );

  // Reset cart to 1 item for standard happy path
  await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0001", quantity: 1, mode: "set" },
  });

  const preview = await client.callTool({
    name: "preview_order",
    arguments: {},
  });
  assert(!preview.isError, "preview_order failed");
  const previewText = (preview.content as { text: string }[])[0].text;
  const { confirmation_id } = JSON.parse(previewText) as {
    confirmation_id: string;
  };
  assert(confirmation_id.startsWith("conf_"), "Missing confirmation_id");

  const placed = await client.callTool({
    name: "place_order",
    arguments: { confirmation_id },
  });
  assert(!placed.isError, "place_order failed");
  const placedText = (placed.content as { text: string }[])[0].text;
  const { order_id } = JSON.parse(placedText) as { order_id: string };
  assert(order_id.startsWith("ORD-"), "Missing order_id");

  // Replay check
  const replay = await client.callTool({
    name: "place_order",
    arguments: { confirmation_id },
  });
  assert(replay.isError === true, "Replay of used confirmation_id must fail");

  const tracked = await client.callTool({
    name: "track_order",
    arguments: { order_id },
  });
  assert(!tracked.isError, "track_order failed");

  const cancelled = await client.callTool({
    name: "cancel_order",
    arguments: { order_id },
  });
  assert(!cancelled.isError, "cancel_order failed");

  await client.close();
  console.log("All MCP integration checks passed!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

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

  // 1. Provision isolated eval user via POST /api/eval/token
  const tokenRes = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: "veg",
      allergens: ["peanut"],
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
  const client = new Client({ name: "twiggy-mcp-test", version: "1.0.0" });
  await client.connect(transport);

  // 3. Verify all 8 tools exist
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const required of [
    "search_restaurants",
    "get_menu",
    "add_to_cart",
    "view_cart",
    "preview_order",
    "place_order",
    "track_order",
    "cancel_order",
  ]) {
    assert(names.includes(required), `Missing tool: ${required}`);
  }
  console.log("Verified 8 MCP tools:", names.join(", "));

  // 4. Test search_restaurants and get_menu on R001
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

  // 5. Test diet trap: D0002 is Chettinad Chicken (nonveg) at R001
  const dietTrap = await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0002", quantity: 1 },
  });
  assert(dietTrap.isError === true, "Diet trap should reject nonveg dish for veg user");

  // 6. Test place_order without confirmation_id
  const noConf = await client.callTool({
    name: "place_order",
    arguments: { confirmation_id: "conf_invalid_id" },
  });
  assert(noConf.isError === true, "place_order must fail with invalid confirmation_id");

  // 7. Happy path: add D0001 (Mysore Masala Dosa, veg) -> preview_order -> place_order -> track_order -> cancel_order
  const addOk = await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0001", quantity: 1 },
  });
  assert(!addOk.isError, "add_to_cart failed for D0001");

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

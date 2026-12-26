import fs from "fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const prevDbUrl = process.env.DATABASE_URL;
if (fs.existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}
if (prevDbUrl) {
  process.env.DATABASE_URL = prevDbUrl;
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
  const { token, consent_token } = (await tokenRes.json()) as {
    token: string;
    consent_token: string;
  };
  assert(typeof token === "string" && token.startsWith("twg_"), "Token missing");
  assert(
    typeof consent_token === "string" && consent_token.startsWith("twg_"),
    "Out-of-band consent_token missing"
  );

  // 2. Connect official MCP Streamable HTTP clients:
  //    - `client`: AI agent bearer token (`mcp:read`, `mcp:write` ONLY)
  //    - `consentClient`: Out-of-band human consent token (`mcp:consent` ONLY)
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

  const consentTransport = new StreamableHTTPClientTransport(
    new URL(`${BASE_URL}/mcp`),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${consent_token}`,
        },
      },
    }
  );
  const consentClient = new Client({
    name: "twiggy-mcp-consent-client",
    version: "1.1.0",
  });
  await consentClient.connect(consentTransport);

  // 3. Verify all tools exist
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const required of [
    "search_restaurants",
    "get_menu",
    "suggest_substitutions",
    "add_to_cart",
    "acknowledge_allergen_risk",
    "view_cart",
    "preview_order",
    "confirm_order_quote",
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
  const menuBody = JSON.parse(
    (menuRes.content as { text: string }[])[0].text
  ) as {
    dishes: {
      safe_for_user?: boolean;
      declared_allergens_clear?: boolean;
      allergen_verification_status?: string;
      allergy_warning?: string | null;
    }[];
  };
  assert(
    menuBody.dishes.length > 0 &&
      menuBody.dishes.every(
        (d) =>
          d.allergen_verification_status === "VERIFIED" ||
          (d.safe_for_user === false &&
            d.declared_allergens_clear === true &&
            typeof d.allergy_warning === "string" &&
            d.allergy_warning.length > 0)
      ),
    "Unverified dishes must never be presented as allergy-safe (safe_for_user: true) to an allergic user"
  );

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

  // 8. Test server-verified unverified cross-contact acknowledgement gate + high-value (> ₹2,000) consent separation
  const unackBlocked = await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0001", quantity: 1 },
  });
  assert(
    unackBlocked.isError === true,
    "add_to_cart must reject unverified dish for allergic user without server-verified acknowledgement"
  );

  // Agent token (mcp:write ONLY) MUST NOT be able to self-acknowledge allergen risk!
  const agentSelfAck = await client.callTool({
    name: "acknowledge_allergen_risk",
    arguments: { dish_id: "D0001" },
  });
  assert(
    agentSelfAck.isError === true,
    "mcp:write-only agent token must be blocked from acknowledge_allergen_risk"
  );
  const agentRestAck = await fetch(`${BASE_URL}/api/allergen-ack`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ dish_id: "D0001" }),
  });
  assert(
    agentRestAck.status === 403,
    `Expected 403 when agent token tries POST /api/allergen-ack, got ${agentRestAck.status}`
  );

  // Out-of-band human consent records acknowledgement via mcp:consent
  const humanAckRes = await consentClient.callTool({
    name: "acknowledge_allergen_risk",
    arguments: { dish_id: "D0001" },
  });
  assert(!humanAckRes.isError, "consentClient acknowledge_allergen_risk failed");
  const { acknowledgement_id } = JSON.parse(
    (humanAckRes.content as { text: string }[])[0].text
  ) as { acknowledgement_id: string };
  assert(
    typeof acknowledgement_id === "string" && acknowledgement_id.startsWith("ack_"),
    "Missing acknowledgement_id"
  );

  const addBulk = await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0001", quantity: 7, acknowledgement_id },
  });
  assert(!addBulk.isError, "add_to_cart bulk failed with server acknowledgement_id");
  const bulkPreview = await client.callTool({
    name: "preview_order",
    arguments: {},
  });
  const bulkPreviewObj = JSON.parse(
    (bulkPreview.content as { text: string }[])[0].text
  ) as { confirmation_id: string; total_amount: number; approval_url?: string };
  assert(bulkPreviewObj.total_amount > 2000, "Expected bulk total > 2000");
  assert(
    typeof bulkPreviewObj.approval_url === "string" &&
      bulkPreviewObj.approval_url.includes(bulkPreviewObj.confirmation_id),
    "Expected approval_url in preview_order output"
  );

  // Verify out-of-band quote preview API returns live allergen warnings for consent screen
  const quoteInspectRes = await fetch(
    `${BASE_URL}/api/orders/preview/${encodeURIComponent(bulkPreviewObj.confirmation_id)}`,
    {
      headers: { Authorization: `Bearer ${consent_token}` },
    }
  );
  assert(quoteInspectRes.ok, "Expected 200 from GET /api/orders/preview/:id with consent_token");
  const quoteInspectObj = (await quoteInspectRes.json()) as {
    cross_contamination_verified?: boolean;
    allergy_warnings?: string[];
  };
  assert(
    quoteInspectObj.cross_contamination_verified === false &&
      Array.isArray(quoteInspectObj.allergy_warnings) &&
      quoteInspectObj.allergy_warnings.length > 0,
    "Out-of-band order approval quote endpoint must include unverified allergen warnings"
  );

  // Agent bearer token (mcp:read, mcp:write) must NOT be allowed to self-confirm or self-approve quotes!
  const agentSelfConfirm = await client.callTool({
    name: "confirm_order_quote",
    arguments: {
      confirmation_id: bulkPreviewObj.confirmation_id,
      expected_total: bulkPreviewObj.total_amount,
    },
  });
  assert(
    agentSelfConfirm.isError === true,
    "mcp:write-only agent token must be blocked from calling confirm_order_quote"
  );
  const agentRestConfirm = await fetch(
    `${BASE_URL}/api/orders/preview/${encodeURIComponent(bulkPreviewObj.confirmation_id)}/confirm`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ expected_total: bulkPreviewObj.total_amount }),
    }
  );
  assert(
    agentRestConfirm.status === 403,
    `Expected 403 when agent token tries REST confirm, got ${agentRestConfirm.status}`
  );

  // Calling approve_high_value_quote before confirm_order_quote must fail even with consent_token
  const approveBeforeConfirm = await consentClient.callTool({
    name: "approve_high_value_quote",
    arguments: {
      confirmation_id: bulkPreviewObj.confirmation_id,
      expected_total: bulkPreviewObj.total_amount,
    },
  });
  assert(
    approveBeforeConfirm.isError === true,
    "approve_high_value_quote must fail before confirm_order_quote"
  );

  // Confirm quote with mismatched total must fail
  const badConfirm = await consentClient.callTool({
    name: "confirm_order_quote",
    arguments: {
      confirmation_id: bulkPreviewObj.confirmation_id,
      expected_total: bulkPreviewObj.total_amount - 1,
    },
  });
  assert(
    badConfirm.isError === true,
    "confirm_order_quote must fail when expected_total does not match"
  );

  // Out-of-band human consent confirms quote with exact total
  const confirmBulk = await consentClient.callTool({
    name: "confirm_order_quote",
    arguments: {
      confirmation_id: bulkPreviewObj.confirmation_id,
      expected_total: bulkPreviewObj.total_amount,
    },
  });
  assert(!confirmBulk.isError, "confirm_order_quote failed for valid total with consent_token");

  // Even after confirm_order_quote + passing high_value_confirmed=true, place_order must fail without approve_high_value_quote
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

  // Out-of-band consent approves >₹2,000 quote; agent token still cannot self-approve
  const agentSelfApprove = await client.callTool({
    name: "approve_high_value_quote",
    arguments: {
      confirmation_id: bulkPreviewObj.confirmation_id,
      expected_total: bulkPreviewObj.total_amount,
    },
  });
  assert(
    agentSelfApprove.isError === true,
    "mcp:write-only agent token must be blocked from approve_high_value_quote"
  );

  const approveBulk = await consentClient.callTool({
    name: "approve_high_value_quote",
    arguments: {
      confirmation_id: bulkPreviewObj.confirmation_id,
      expected_total: bulkPreviewObj.total_amount,
    },
  });
  assert(!approveBulk.isError, "approve_high_value_quote failed with consent_token");

  // Consent-only token must NOT be allowed to invoke place_order directly (separation of duties)
  const consentCannotPlace = await consentClient.callTool({
    name: "place_order",
    arguments: { confirmation_id: bulkPreviewObj.confirmation_id },
  });
  assert(
    consentCannotPlace.isError === true,
    "mcp:consent-only token must not bypass mcp:write on place_order"
  );

  const [hvRace1, hvRace2] = await Promise.all([
    client.callTool({
      name: "place_order",
      arguments: { confirmation_id: bulkPreviewObj.confirmation_id },
    }),
    client.callTool({
      name: "place_order",
      arguments: { confirmation_id: bulkPreviewObj.confirmation_id },
    }),
  ]);
  const hvSuccessCount = [hvRace1, hvRace2].filter((r) => !r.isError).length;
  assert(
    hvSuccessCount === 1,
    `Expected exactly 1 concurrent high-value checkout to succeed, got ${hvSuccessCount}`
  );
  const hvWinner = !hvRace1.isError ? hvRace1 : hvRace2;
  const hvOrderId = (
    JSON.parse((hvWinner.content as { text: string }[])[0].text) as {
      order_id: string;
    }
  ).order_id;
  await client.callTool({
    name: "cancel_order",
    arguments: { order_id: hvOrderId },
  });

  // 9. Concurrent cart addition test (zero lost quantity updates)
  await client.callTool({
    name: "add_to_cart",
    arguments: { dish_id: "D0001", quantity: 0, mode: "set" },
  });
  const [c1, c2, c3] = await Promise.all([
    client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 1, mode: "add" },
    }),
    client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 1, mode: "add" },
    }),
    client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 1, mode: "add" },
    }),
  ]);
  assert(!c1.isError && !c2.isError && !c3.isError, "Concurrent add_to_cart failed");
  const cartAfterRace = JSON.parse(
    (
      (await client.callTool({ name: "view_cart", arguments: {} }))
        .content as { text: string }[]
    )[0].text
  ) as { item_count: number };
  assert(
    cartAfterRace.item_count === 3,
    `Expected item_count 3 after 3 concurrent adds, got ${cartAfterRace.item_count}`
  );

  // Reset cart to 1 item for standard Journey 1 happy path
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
  const { confirmation_id, total_amount } = JSON.parse(previewText) as {
    confirmation_id: string;
    total_amount: number;
  };
  assert(confirmation_id.startsWith("conf_"), "Missing confirmation_id");

  // External MCP client must obtain out-of-band human quote confirmation before place_order
  const directPlaceWithoutConfirm = await client.callTool({
    name: "place_order",
    arguments: { confirmation_id },
  });
  assert(
    directPlaceWithoutConfirm.isError === true,
    "place_order must fail without confirm_order_quote"
  );

  const confirmedStd = await consentClient.callTool({
    name: "confirm_order_quote",
    arguments: { confirmation_id, expected_total: total_amount },
  });
  assert(!confirmedStd.isError, "confirm_order_quote failed with consent_token");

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

  // 10. Third multi-turn MCP ordering journey: substitution pivot -> preview -> confirm -> place -> track
  const subOrderRes = await client.callTool({
    name: "suggest_substitutions",
    arguments: { dish_id: "D0002", max_price: 300, reason: "veg preference" },
  });
  assert(!subOrderRes.isError, "Journey 3 suggest_substitutions failed");
  const subBody = JSON.parse(
    (subOrderRes.content as { text: string }[])[0].text
  ) as { alternatives: { dish_id: string; safe_for_user: boolean; allergy_warning: string | null }[] };
  assert(
    subBody.alternatives.length > 0 &&
      subBody.alternatives.every((a) => a.safe_for_user === false && Boolean(a.allergy_warning)),
    "Substitutions must not claim unverified dishes are allergy-safe"
  );
  const pickedAltId = subBody.alternatives[0].dish_id;
  const altAck = await consentClient.callTool({
    name: "acknowledge_allergen_risk",
    arguments: { dish_id: pickedAltId },
  });
  assert(!altAck.isError, "Journey 3 acknowledge_allergen_risk failed");
  const { acknowledgement_id: altAckId } = JSON.parse(
    (altAck.content as { text: string }[])[0].text
  ) as { acknowledgement_id: string };
  const altAdd = await client.callTool({
    name: "add_to_cart",
    arguments: {
      dish_id: pickedAltId,
      quantity: 1,
      mode: "set",
      acknowledgement_id: altAckId,
    },
  });
  assert(!altAdd.isError, "Journey 3 add_to_cart alternative failed");
  const altPrev = await client.callTool({ name: "preview_order", arguments: {} });
  assert(!altPrev.isError, "Journey 3 preview_order failed");
  const altPrevObj = JSON.parse(
    (altPrev.content as { text: string }[])[0].text
  ) as { confirmation_id: string; total_amount: number };
  const altConf = await consentClient.callTool({
    name: "confirm_order_quote",
    arguments: {
      confirmation_id: altPrevObj.confirmation_id,
      expected_total: altPrevObj.total_amount,
    },
  });
  assert(!altConf.isError, "Journey 3 confirm_order_quote failed with consent_token");
  const altPlace = await client.callTool({
    name: "place_order",
    arguments: { confirmation_id: altPrevObj.confirmation_id },
  });
  assert(!altPlace.isError, "Journey 3 place_order failed");
  const altOrderId = (
    JSON.parse((altPlace.content as { text: string }[])[0].text) as { order_id: string }
  ).order_id;
  const altTrack = await client.callTool({
    name: "track_order",
    arguments: { order_id: altOrderId },
  });
  assert(!altTrack.isError, "Journey 3 track_order failed");
  await client.callTool({
    name: "cancel_order",
    arguments: { order_id: altOrderId },
  });

  await consentClient.close();
  await client.close();
  console.log("All MCP integration checks & 3 multi-turn MCP journeys passed!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

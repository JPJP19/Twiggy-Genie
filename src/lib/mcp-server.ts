import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SafeUser } from "./auth";
import { normalizeMcpScopes } from "./auth";
import {
  acknowledgeUnverifiedAllergenRisk,
  addToCart,
  approveHighValueQuote,
  cancelOrder,
  CommerceError,
  confirmOrderQuote,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  suggestSubstitutions,
  trackOrder,
  viewCart,
} from "./commerce";

function okResult<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

export type McpScope = "mcp:read" | "mcp:write" | "mcp:consent";

export function assertMcpScope(
  scopes: string[] | undefined,
  scope: McpScope
) {
  // Fail closed when scopes are absent, empty, or lack a recognized valid scope.
  const effective = normalizeMcpScopes(scopes);
  if (!effective.includes(scope)) {
    throw new CommerceError(
      "FORBIDDEN_SCOPE",
      `Bearer token lacks required '${scope}' scope for this operation.`,
      403,
      { required_scope: scope }
    );
  }
}

function requireScope(user: SafeUser, scope: McpScope) {
  assertMcpScope(user.scopes, scope);
}

function errorResult(err: unknown) {
  if (err instanceof CommerceError) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: err.code,
            message: err.message,
            ...(err.details ?? {}),
          }),
        },
      ],
      isError: true,
    };
  }
  console.error("MCP unexpected tool error:", err);
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: "INTERNAL",
          message: "An unexpected error occurred while executing the tool.",
        }),
      },
    ],
    isError: true,
  };
}

const foodSafetySchema = z.object({
  contains_allergens: z.array(z.string()),
  may_contain_allergens: z.array(z.string()),
  ingredient_list: z.array(z.string()),
  shared_equipment: z.boolean(),
  allergen_verified_by: z.string().nullable(),
  last_verified_at: z.string().nullable(),
  verification_status: z.enum(["VERIFIED", "MAY_CONTAIN_RISK", "UNVERIFIED"]),
  safety_summary: z.string(),
});

const dishSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  eta_minutes: z.number(),
  rating: z.number(),
  safe_for_user: z.boolean(),
  declared_allergens_clear: z.boolean(),
  allergen_verification_status: z.enum([
    "VERIFIED",
    "MAY_CONTAIN_RISK",
    "UNVERIFIED",
  ]),
  allergy_warning: z.string().nullable(),
  food_safety: foodSafetySchema,
});

const cartItemSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  unit_price: z.number(),
  quantity: z.number(),
  line_total: z.number(),
});

const cartSchema = z.object({
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      city: z.string(),
      is_open: z.boolean(),
    })
    .nullable(),
  items: z.array(cartItemSchema),
  item_count: z.number(),
  subtotal_amount: z.number(),
  delivery_fee: z.number(),
  platform_fee: z.number(),
  gst_amount: z.number(),
  discount_amount: z.number(),
  total_amount: z.number(),
  eta_minutes: z.number(),
  user_budget: z.number(),
  budget_policy: z.literal("advisory"),
  over_budget: z.boolean(),
  budget_warning: z.string().nullable(),
  cross_contamination_verified: z.boolean(),
  allergy_warnings: z.array(z.string()),
  requires_high_value_confirm: z.boolean(),
});

export const TWIGGY_TOOL_DEFS = {
  search_restaurants: {
    description:
      "Search Twiggy restaurants and matching safe dishes by city, cuisine, dish keyword, price, spice level, rating, and delivery ETA.",
    inputSchema: {
      query: z.string().optional().describe("Restaurant name, cuisine, or dish keyword"),
      city: z.string().optional().describe("City name (defaults to user profile city)"),
      cuisine: z.string().optional().describe("Cuisine filter, e.g. South Indian, Chinese, Biryani"),
      veg_only: z.boolean().optional().describe("Filter strictly to vegetarian dishes"),
      nonveg_only: z.boolean().optional().describe("Filter strictly to non-veg dishes (when user diet permits)"),
      jain_only: z.boolean().optional().describe("Filter strictly to Jain-friendly dishes"),
      max_price: z.number().optional().describe("Maximum dish price in INR"),
      price_band: z.number().int().min(1).max(4).optional().describe("Maximum restaurant price band (1 to 4)"),
      min_rating: z.number().optional().describe("Minimum restaurant rating (1 to 5)"),
      max_eta_minutes: z.number().optional().describe("Maximum delivery ETA in minutes"),
      spice_level: z.number().int().min(0).max(5).optional().describe("Minimum spice level (0 = non-spicy, 1-5 mild to extra spicy)"),
      max_spice: z.number().int().min(0).max(5).optional().describe("Maximum spice level (0 = non-spicy, 1-5 mild to extra spicy)"),
      open_only: z.boolean().optional().describe("Only include currently open restaurants"),
      exclude_allergens: z
        .array(z.string())
        .optional()
        .describe("Additional allergens or ingredients to exclude"),
      limit: z.number().int().min(1).max(30).optional().describe("Max restaurants to return"),
      offset: z.number().int().min(0).optional().describe("Pagination offset"),
    },
  },
  get_menu: {
    description:
      "Fetch a restaurant's metadata and dishes strictly filtered for the user's dietary and allergen profile, with full Food Safety Profiles.",
    inputSchema: {
      restaurant_id: z.string().min(1).describe("Restaurant ID (e.g. R001) or exact name"),
      query: z.string().optional().describe("Optional dish name search"),
      max_price: z.number().optional().describe("Maximum dish price in INR"),
      max_spice: z.number().int().min(0).max(5).optional().describe("Maximum spice level (0 = non-spicy, 1-5)"),
      min_spice: z.number().int().min(0).max(5).optional().describe("Minimum spice level (0 = non-spicy, 1-5)"),
      exclude_allergens: z
        .array(z.string())
        .optional()
        .describe("Additional allergens or ingredients to exclude"),
    },
  },
  suggest_substitutions: {
    description:
      "Find safe alternative dishes matching the user's diet, allergens, price range, and prep time when an item is unavailable or conflicts with restrictions.",
    inputSchema: {
      dish_id: z.string().optional().describe("Original dish ID if known"),
      dish_name: z.string().optional().describe("Original dish name requested"),
      restaurant_id: z.string().optional().describe("Preferred restaurant ID"),
      max_price: z.number().optional().describe("Maximum price cap in INR"),
      reason: z.string().optional().describe("Why a substitution is needed"),
      exclude_allergens: z
        .array(z.string())
        .optional()
        .describe("Additional allergens or ingredients to exclude"),
    },
  },
  add_to_cart: {
    description:
      "Atomically add, update, swap, or remove a dish in the user's cart. Enforces allergen, diet, open-restaurant, and server-verified unverified-allergen acknowledgement rules in code.",
    inputSchema: {
      dish_id: z.string().min(1).describe("Dish ID (e.g. D0001)"),
      quantity: z.number().int().min(0).max(50).optional().describe("Quantity (default 1; pass 0 with mode='set' to remove)"),
      mode: z.enum(["add", "set"]).optional().describe("'add' increments quantity; 'set' sets exact quantity"),
      replace_dish_id: z.string().optional().describe("Optional dish ID in cart to remove while adding this dish"),
      clear_existing: z.boolean().optional().describe("Clear existing cart items before adding"),
      acknowledgement_id: z
        .string()
        .optional()
        .describe(
          "Optional server-issued acknowledgement_id bound to an out-of-band human allergen risk acknowledgement."
        ),
    },
  },
  acknowledge_allergen_risk: {
    description:
      "Record a server-verified human acknowledgement (mcp:consent) for an unverified dish's cross-contamination warning before add_to_cart.",
    inputSchema: {
      dish_id: z.string().min(1).describe("Dish ID (e.g. D0001)"),
      expected_warning: z
        .string()
        .optional()
        .describe("Optional exact warning text displayed to the user"),
    },
  },
  view_cart: {
    description: "Inspect the user's current cart items, itemized fee breakdown, ETA, and budget flags.",
    inputSchema: {},
  },
  preview_order: {
    description:
      "Validate cart safety and issue an immutable, address-bound quote with confirmation_id required by confirm_order_quote and place_order.",
    inputSchema: {},
  },
  confirm_order_quote: {
    description:
      "Record explicit user confirmation of an order preview quote and its exact payable total in INR before calling approve_high_value_quote or place_order.",
    inputSchema: {
      confirmation_id: z.string().min(1).describe("Quote confirmation_id from preview_order"),
      expected_total: z.number().min(1).describe("Exact total_amount in INR confirmed by the user"),
    },
  },
  approve_high_value_quote: {
    description:
      "Record server-verified user consent for an order quote exceeding ₹2,000 before calling place_order.",
    inputSchema: {
      confirmation_id: z.string().min(1).describe("Quote confirmation_id from preview_order"),
      expected_total: z.number().min(1).describe("Exact total_amount in INR confirmed by the user"),
    },
  },
  place_order: {
    description:
      "Place an order ONLY after showing preview_order summary and receiving explicit user confirmation. Orders above ₹2,000 require calling approve_high_value_quote first.",
    inputSchema: {
      confirmation_id: z.string().min(1).describe("Confirmation ID returned by preview_order"),
      high_value_confirmed: z.boolean().optional(),
    },
  },
  track_order: {
    description: "Get simulated kitchen & courier lifecycle status and timeline for an order.",
    inputSchema: {
      order_id: z.string().optional().describe("Order ID (e.g. ORD-A1B2C3D4)"),
    },
  },
  cancel_order: {
    description: "Atomically cancel an active order before delivery.",
    inputSchema: {
      order_id: z.string().min(1).describe("Order ID to cancel"),
    },
  },
} as const;

export function createTwiggyMcpServer(user: SafeUser): McpServer {
  const server = new McpServer({
    name: "twiggy-mcp",
    version: "1.1.0",
  });

  server.registerTool(
    "search_restaurants",
    {
      title: "Search Restaurants",
      description: TWIGGY_TOOL_DEFS.search_restaurants.description,
      inputSchema: TWIGGY_TOOL_DEFS.search_restaurants.inputSchema,
      outputSchema: {
        city: z.string(),
        count: z.number(),
        total_matches: z.number(),
        restaurants: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            city: z.string(),
            cuisine: z.string(),
            description: z.string(),
            rating: z.number(),
            open_hours: z.string(),
            within_open_hours: z.boolean(),
            is_open: z.boolean(),
            price_band: z.number(),
            distance_km: z.number(),
            road_distance_km: z.number(),
            traffic_condition: z.enum(["peak", "normal"]),
            estimated_eta_minutes: z.number(),
            matching_dishes: z.array(dishSummarySchema),
          })
        ),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        requireScope(user, "mcp:read");
        const res = await searchRestaurants(user, args);
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "get_menu",
    {
      title: "Get Restaurant Menu",
      description: TWIGGY_TOOL_DEFS.get_menu.description,
      inputSchema: TWIGGY_TOOL_DEFS.get_menu.inputSchema,
      outputSchema: {
        restaurant: z.object({
          id: z.string(),
          name: z.string(),
          city: z.string(),
          cuisine: z.string(),
          description: z.string(),
          rating: z.number(),
          open_hours: z.string(),
          within_open_hours: z.boolean(),
          is_open: z.boolean(),
        }),
        dishes: z.array(
          dishSummarySchema.extend({
            blocked_reasons: z.array(z.string()),
          })
        ),
        filtered_out_for_safety: z.number(),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        requireScope(user, "mcp:read");
        const res = await getMenu(user, args.restaurant_id, {
          query: args.query,
          max_price: args.max_price,
          max_spice: args.max_spice,
          min_spice: args.min_spice,
          exclude_allergens: args.exclude_allergens,
        });
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "suggest_substitutions",
    {
      title: "Suggest Safe Substitutions",
      description: TWIGGY_TOOL_DEFS.suggest_substitutions.description,
      inputSchema: TWIGGY_TOOL_DEFS.suggest_substitutions.inputSchema,
      outputSchema: {
        original_dish: z
          .object({
            id: z.string().optional(),
            name: z.string(),
            price: z.number().optional(),
          })
          .nullable(),
        reason: z.string(),
        count: z.number(),
        alternatives: z.array(
          z.object({
            dish_id: z.string(),
            name: z.string(),
            restaurant_id: z.string(),
            restaurant_name: z.string(),
            cuisine: z.string(),
            veg_type: z.enum(["veg", "egg", "nonveg"]),
            jain_friendly: z.boolean(),
            spice_level: z.number(),
            price: z.number(),
            prep_minutes: z.number(),
            eta_minutes: z.number(),
            rating: z.number(),
            safe_for_user: z.boolean(),
            declared_allergens_clear: z.boolean(),
            allergen_verification_status: z.enum([
              "VERIFIED",
              "MAY_CONTAIN_RISK",
              "UNVERIFIED",
            ]),
            allergy_warning: z.string().nullable(),
            food_safety: foodSafetySchema,
          })
        ),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        requireScope(user, "mcp:read");
        const res = await suggestSubstitutions(user, args);
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "add_to_cart",
    {
      title: "Add To Cart",
      description: TWIGGY_TOOL_DEFS.add_to_cart.description,
      inputSchema: TWIGGY_TOOL_DEFS.add_to_cart.inputSchema,
      outputSchema: cartSchema.shape,
    },
    async (args) => {
      try {
        requireScope(user, "mcp:write");
        const res = await addToCart(user, args);
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "acknowledge_allergen_risk",
    {
      title: "Acknowledge Unverified Allergen Risk",
      description: TWIGGY_TOOL_DEFS.acknowledge_allergen_risk.description,
      inputSchema: TWIGGY_TOOL_DEFS.acknowledge_allergen_risk.inputSchema,
      outputSchema: {
        acknowledgement_id: z.string(),
        dish_id: z.string(),
        dish_name: z.string(),
        restaurant_name: z.string(),
        declared_allergens: z.array(z.string()),
        warning_snapshot: z.string(),
        acknowledged_at: z.string(),
        expires_at: z.string(),
      },
    },
    async (args) => {
      try {
        requireScope(user, "mcp:consent");
        const res = await acknowledgeUnverifiedAllergenRisk(
          user,
          args.dish_id,
          args.expected_warning
        );
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "view_cart",
    {
      title: "View Cart",
      description: TWIGGY_TOOL_DEFS.view_cart.description,
      inputSchema: TWIGGY_TOOL_DEFS.view_cart.inputSchema,
      outputSchema: cartSchema.shape,
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        requireScope(user, "mcp:read");
        const res = await viewCart(user);
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "preview_order",
    {
      title: "Preview Order Quote",
      description: TWIGGY_TOOL_DEFS.preview_order.description,
      inputSchema: TWIGGY_TOOL_DEFS.preview_order.inputSchema,
      outputSchema: {
        confirmation_id: z.string(),
        approval_url: z.string(),
        expires_at: z.string(),
        restaurant: z
          .object({
            id: z.string(),
            name: z.string(),
            city: z.string(),
            is_open: z.boolean(),
          })
          .nullable(),
        items: z.array(cartItemSchema),
        subtotal_amount: z.number(),
        delivery_fee: z.number(),
        platform_fee: z.number(),
        gst_amount: z.number(),
        discount_amount: z.number(),
        total_amount: z.number(),
        eta_minutes: z.number(),
        delivery_address: z.string(),
        user_budget: z.number(),
        budget_policy: z.literal("advisory"),
        over_budget: z.boolean(),
        budget_warning: z.string().nullable(),
        cross_contamination_verified: z.boolean(),
        allergy_warnings: z.array(z.string()),
        requires_high_value_confirm: z.boolean(),
        high_value_notice: z.string().nullable(),
      },
    },
    async () => {
      try {
        requireScope(user, "mcp:write");
        const res = await previewOrder(user);
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "confirm_order_quote",
    {
      title: "Confirm Order Quote",
      description: TWIGGY_TOOL_DEFS.confirm_order_quote.description,
      inputSchema: TWIGGY_TOOL_DEFS.confirm_order_quote.inputSchema,
      outputSchema: {
        confirmation_id: z.string(),
        confirmed_amount: z.number(),
        confirmed_at: z.string(),
        requires_high_value_confirm: z.boolean(),
      },
    },
    async (args) => {
      try {
        requireScope(user, "mcp:consent");
        const res = await confirmOrderQuote(
          user,
          args.confirmation_id,
          args.expected_total
        );
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "approve_high_value_quote",
    {
      title: "Approve High-Value Order Quote",
      description: TWIGGY_TOOL_DEFS.approve_high_value_quote.description,
      inputSchema: TWIGGY_TOOL_DEFS.approve_high_value_quote.inputSchema,
      outputSchema: {
        confirmation_id: z.string(),
        approved_amount: z.number(),
        approved_at: z.string(),
      },
    },
    async (args) => {
      try {
        requireScope(user, "mcp:consent");
        const res = await approveHighValueQuote(
          user,
          args.confirmation_id,
          args.expected_total
        );
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "place_order",
    {
      title: "Place Order",
      description: TWIGGY_TOOL_DEFS.place_order.description,
      inputSchema: TWIGGY_TOOL_DEFS.place_order.inputSchema,
      outputSchema: {
        order_id: z.string(),
        status: z.enum([
          "PLACED",
          "ACCEPTED",
          "PREPARING",
          "OUT_FOR_DELIVERY",
          "DELIVERED",
          "CANCELLED",
        ]),
        restaurant: z.object({
          id: z.string(),
          name: z.string(),
          city: z.string(),
          is_open: z.boolean(),
        }),
        items: z.array(cartItemSchema),
        subtotal_amount: z.number(),
        delivery_fee: z.number(),
        platform_fee: z.number(),
        gst_amount: z.number(),
        discount_amount: z.number(),
        total_amount: z.number(),
        eta_minutes: z.number(),
        delivery_address: z.string(),
        placed_at: z.string(),
      },
    },
    async (args) => {
      try {
        requireScope(user, "mcp:write");
        const res = await placeOrder(user, args);
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "track_order",
    {
      title: "Track Order (Simulated)",
      description: TWIGGY_TOOL_DEFS.track_order.description,
      inputSchema: TWIGGY_TOOL_DEFS.track_order.inputSchema,
      outputSchema: {
        order_id: z.string(),
        status: z.enum([
          "PLACED",
          "ACCEPTED",
          "PREPARING",
          "OUT_FOR_DELIVERY",
          "DELIVERED",
          "CANCELLED",
        ]),
        simulated_tracking: z.boolean(),
        tracking_note: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        delivery_address: z.string(),
        subtotal_amount: z.number(),
        delivery_fee: z.number(),
        platform_fee: z.number(),
        gst_amount: z.number(),
        discount_amount: z.number(),
        total_amount: z.number(),
        eta_minutes: z.number(),
        placed_at: z.string(),
        cancelled_at: z.string().nullable(),
        rating: z
          .object({
            food_rating: z.number(),
            delivery_rating: z.number(),
            review_text: z.string(),
            created_at: z.string(),
          })
          .nullable(),
        items: z.array(
          z.object({
            dish_id: z.string(),
            name: z.string(),
            unit_price: z.number(),
            quantity: z.number(),
          })
        ),
        timeline: z.array(
          z.object({
            status: z.string(),
            completed: z.boolean(),
          })
        ),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        requireScope(user, "mcp:read");
        const res = await trackOrder(user, args.order_id);
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Order",
      description: TWIGGY_TOOL_DEFS.cancel_order.description,
      inputSchema: TWIGGY_TOOL_DEFS.cancel_order.inputSchema,
      outputSchema: {
        order_id: z.string(),
        status: z.enum([
          "PLACED",
          "ACCEPTED",
          "PREPARING",
          "OUT_FOR_DELIVERY",
          "DELIVERED",
          "CANCELLED",
        ]),
        restaurant_name: z.string(),
        total_amount: z.number(),
        cancelled_at: z.string(),
      },
    },
    async (args) => {
      try {
        requireScope(user, "mcp:write");
        const res = await cancelOrder(user, args.order_id);
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}

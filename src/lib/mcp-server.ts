import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SafeUser } from "./auth";
import {
  addToCart,
  cancelOrder,
  CommerceError,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from "./commerce";

function okResult<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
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
  const message = err instanceof Error ? err.message : "Tool execution failed.";
  return {
    content: [
      { type: "text" as const, text: JSON.stringify({ error: "INTERNAL", message }) },
    ],
    isError: true,
  };
}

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
  total_amount: z.number(),
  eta_minutes: z.number(),
  user_budget: z.number(),
  over_budget: z.boolean(),
  requires_high_value_confirm: z.boolean(),
});

export function createTwiggyMcpServer(user: SafeUser): McpServer {
  const server = new McpServer({
    name: "twiggy-mcp",
    version: "1.0.0",
  });

  server.registerTool(
    "search_restaurants",
    {
      title: "Search Restaurants",
      description:
        "Search Twiggy restaurants and matching safe dishes by city, cuisine, dish keyword, price, spice level, rating, and delivery ETA.",
      inputSchema: {
        query: z.string().optional().describe("Restaurant name, cuisine, or dish keyword"),
        city: z.string().optional().describe("City name (defaults to user profile city)"),
        cuisine: z.string().optional().describe("Cuisine filter, e.g. South Indian, Chinese, Biryani"),
        veg_only: z.boolean().optional().describe("Filter strictly to vegetarian dishes"),
        jain_only: z.boolean().optional().describe("Filter strictly to Jain-friendly dishes"),
        max_price: z.number().optional().describe("Maximum dish price in INR"),
        price_band: z.number().int().min(1).max(4).optional().describe("Maximum restaurant price band (1 to 4)"),
        min_rating: z.number().optional().describe("Minimum restaurant rating (1 to 5)"),
        max_eta_minutes: z.number().optional().describe("Maximum delivery ETA in minutes"),
        spice_level: z.number().int().min(1).max(5).optional().describe("Minimum spice level (1 to 5)"),
        max_spice: z.number().int().min(1).max(5).optional().describe("Maximum spice level (1 to 5)"),
        open_only: z.boolean().optional().describe("Only include currently open restaurants"),
        limit: z.number().int().min(1).max(30).optional().describe("Max restaurants to return"),
      },
      outputSchema: {
        city: z.string(),
        count: z.number(),
        restaurants: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            city: z.string(),
            cuisine: z.string(),
            description: z.string(),
            rating: z.number(),
            open_hours: z.string(),
            is_open: z.boolean(),
            price_band: z.number(),
            distance_km: z.number(),
            estimated_eta_minutes: z.number(),
            matching_dishes: z.array(dishSummarySchema),
          })
        ),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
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
      description:
        "Fetch a restaurant's metadata and dishes filtered for the user's dietary and allergen profile.",
      inputSchema: {
        restaurant_id: z.string().min(1).describe("Restaurant ID (e.g. R001) or exact name"),
        query: z.string().optional().describe("Optional dish name search"),
        max_price: z.number().optional().describe("Maximum dish price in INR"),
        max_spice: z.number().int().min(1).max(5).optional().describe("Maximum spice level (1 to 5)"),
        min_spice: z.number().int().min(1).max(5).optional().describe("Minimum spice level (1 to 5)"),
        include_unsafe: z.boolean().optional().describe("Include incompatible dishes marked with blocked_reasons"),
      },
      outputSchema: {
        restaurant: z.object({
          id: z.string(),
          name: z.string(),
          city: z.string(),
          cuisine: z.string(),
          description: z.string(),
          rating: z.number(),
          open_hours: z.string(),
          is_open: z.boolean(),
        }),
        dishes: z.array(
          dishSummarySchema.extend({
            safe_for_user: z.boolean(),
            blocked_reasons: z.array(z.string()),
          })
        ),
        filtered_out_for_safety: z.number(),
        unsafe_matches: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            reasons: z.array(z.string()),
          })
        ),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const res = await getMenu(user, args.restaurant_id, {
          query: args.query,
          max_price: args.max_price,
          max_spice: args.max_spice,
          min_spice: args.min_spice,
          include_unsafe: args.include_unsafe,
        });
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
      description:
        "Add or update a dish in the user's cart. Enforces allergen, diet, and open-restaurant rules in code.",
      inputSchema: {
        dish_id: z.string().min(1).describe("Dish ID (e.g. D0001)"),
        quantity: z.number().int().min(0).max(50).optional().describe("Quantity (default 1; pass 0 with mode='set' to remove)"),
        mode: z.enum(["add", "set"]).optional().describe("'add' increments quantity; 'set' sets exact quantity"),
        replace_dish_id: z.string().optional().describe("Optional dish ID in cart to remove while adding this dish"),
        clear_existing: z.boolean().optional().describe("Clear existing cart items before adding"),
      },
      outputSchema: cartSchema.shape,
    },
    async (args) => {
      try {
        const res = await addToCart(user, args);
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
      description: "Inspect the user's current cart items, total amount, ETA, and budget flags.",
      inputSchema: {},
      outputSchema: cartSchema.shape,
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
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
      title: "Preview Order",
      description:
        "Validate the cart and generate a short-lived confirmation_id required by place_order.",
      inputSchema: {},
      outputSchema: {
        confirmation_id: z.string(),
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
        total_amount: z.number(),
        eta_minutes: z.number(),
        delivery_address: z.string(),
        requires_high_value_confirm: z.boolean(),
        high_value_notice: z.string().nullable(),
      },
    },
    async () => {
      try {
        const res = await previewOrder(user);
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
      description:
        "Place an order using an unexpired confirmation_id returned by preview_order. Orders above ₹2,000 require high_value_confirmed=true.",
      inputSchema: {
        confirmation_id: z.string().min(1).describe("Confirmation ID returned by preview_order"),
        high_value_confirmed: z.boolean().optional().describe("Required true when total exceeds ₹2,000"),
      },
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
        total_amount: z.number(),
        eta_minutes: z.number(),
        delivery_address: z.string(),
        placed_at: z.string(),
      },
    },
    async (args) => {
      try {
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
      title: "Track Order",
      description:
        "Get live simulated status and timeline for an order (or latest order if order_id is omitted).",
      inputSchema: {
        order_id: z.string().optional().describe("Order ID (e.g. ORD-A1B2C3D4)"),
      },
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
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        delivery_address: z.string(),
        total_amount: z.number(),
        eta_minutes: z.number(),
        placed_at: z.string(),
        cancelled_at: z.string().nullable(),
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
      description: "Cancel an active order that has not been delivered yet.",
      inputSchema: {
        order_id: z.string().min(1).describe("Order ID to cancel"),
      },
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
        const res = await cancelOrder(user, args.order_id);
        return okResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}

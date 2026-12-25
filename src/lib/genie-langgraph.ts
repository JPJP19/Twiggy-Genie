import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import {
  AIMessage,
  HumanMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { createReactAgent } from "@langchain/langgraph/prebuilt";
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

function serializeResult(data: unknown): string {
  return JSON.stringify(data);
}

function serializeError(err: unknown): string {
  if (err instanceof CommerceError) {
    return JSON.stringify({
      ok: false,
      error: err.code,
      message: err.message,
      ...(err.details ?? {}),
    });
  }
  return JSON.stringify({
    ok: false,
    error: "INTERNAL",
    message: err instanceof Error ? err.message : "Tool execution failed.",
  });
}

export function createLangGraphTools(user: SafeUser) {
  return [
    tool(
      async (args) => {
        try {
          return serializeResult(await searchRestaurants(user, args));
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "search_restaurants",
        description:
          "Search Twiggy restaurants and matching safe dishes by city, cuisine, dish keyword, price, spice level, rating, and delivery ETA.",
        schema: z.object({
          query: z.string().optional().describe("Restaurant name, cuisine, or dish keyword"),
          city: z.string().optional().describe("City name (defaults to user profile city)"),
          cuisine: z.string().optional().describe("Cuisine filter"),
          veg_only: z.boolean().optional().describe("Filter strictly to veg dishes"),
          max_price: z.number().optional().describe("Maximum dish price in INR"),
          min_rating: z.number().optional().describe("Minimum restaurant rating"),
          max_eta_minutes: z.number().optional().describe("Maximum delivery ETA in minutes"),
          spice_level: z.number().int().min(1).max(5).optional().describe("Minimum spice level (1 to 5)"),
          open_only: z.boolean().optional().describe("Only include open restaurants"),
          limit: z.number().int().min(1).max(30).optional().describe("Max restaurants to return"),
        }),
      }
    ),

    tool(
      async (args) => {
        try {
          return serializeResult(
            await getMenu(user, args.restaurant_id, {
              query: args.query,
              max_price: args.max_price,
              max_spice: args.max_spice,
              min_spice: args.min_spice,
              include_unsafe: args.include_unsafe,
            })
          );
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "get_menu",
        description:
          "Fetch a restaurant's menu filtered for the user's dietary and allergen profile.",
        schema: z.object({
          restaurant_id: z.string().min(1).describe("Restaurant ID (e.g. R001) or exact name"),
          query: z.string().optional().describe("Dish keyword"),
          max_price: z.number().optional().describe("Maximum dish price in INR"),
          max_spice: z.number().int().min(1).max(5).optional().describe("Maximum spice level (1 to 5)"),
          min_spice: z.number().int().min(1).max(5).optional().describe("Minimum spice level (1 to 5)"),
          include_unsafe: z.boolean().optional().describe("Include incompatible dishes with blocked_reasons"),
        }),
      }
    ),

    tool(
      async (args) => {
        try {
          return serializeResult(await addToCart(user, args));
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "add_to_cart",
        description:
          "Add, update, swap, or remove a dish in the user's cart. Enforces allergen, diet, and open-restaurant rules.",
        schema: z.object({
          dish_id: z.string().min(1).describe("Dish ID (e.g. D0001)"),
          quantity: z.number().int().min(0).max(50).optional().describe("Quantity (0 with mode='set' removes item)"),
          mode: z.enum(["add", "set"]).optional().describe("'add' increments; 'set' sets exact quantity"),
          replace_dish_id: z.string().optional().describe("Dish ID to remove while adding this dish"),
          clear_existing: z.boolean().optional().describe("Clear existing cart before adding"),
        }),
      }
    ),

    tool(
      async () => {
        try {
          return serializeResult(await viewCart(user));
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "view_cart",
        description: "Inspect the user's current cart items, total, ETA, and budget flags.",
        schema: z.object({}),
      }
    ),

    tool(
      async () => {
        try {
          return serializeResult(await previewOrder(user));
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "preview_order",
        description:
          "Validate the cart and generate a short-lived confirmation_id required by place_order.",
        schema: z.object({}),
      }
    ),

    tool(
      async (args) => {
        try {
          return serializeResult(await placeOrder(user, args));
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "place_order",
        description:
          "Place an order ONLY after showing preview_order summary and receiving explicit user confirmation. Orders above ₹2,000 require high_value_confirmed=true after a second confirmation.",
        schema: z.object({
          confirmation_id: z.string().min(1).describe("Confirmation ID from preview_order"),
          high_value_confirmed: z.boolean().optional().describe("Set true only after user confirms an order above ₹2,000"),
        }),
      }
    ),

    tool(
      async (args) => {
        try {
          return serializeResult(await trackOrder(user, args.order_id));
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "track_order",
        description: "Track live simulated order status and timeline.",
        schema: z.object({
          order_id: z.string().optional().describe("Order ID (defaults to latest order)"),
        }),
      }
    ),

    tool(
      async (args) => {
        try {
          return serializeResult(await cancelOrder(user, args.order_id));
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "cancel_order",
        description: "Cancel an active order that has not been delivered yet.",
        schema: z.object({
          order_id: z.string().min(1).describe("Order ID to cancel"),
        }),
      }
    ),
  ];
}

export function createGenieGraph(
  user: SafeUser,
  systemPrompt: string,
  apiKey: string,
  temperature = 0.2
) {
  const modelName = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const llm = new ChatGoogleGenerativeAI({
    model: modelName,
    apiKey,
    temperature,
    streaming: true,
    maxRetries: 2,
  });

  const tools = createLangGraphTools(user);
  return createReactAgent({
    llm,
    tools,
    prompt: systemPrompt,
  });
}

export function toLangChainMessages(
  messages: { role: string; content: string }[]
): BaseMessage[] {
  return messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) =>
      m.role === "user"
        ? new HumanMessage(m.content || "")
        : new AIMessage(m.content || "")
    );
}

export function extractTextFromChunkContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (
          typeof part === "object" &&
          part !== null &&
          "type" in part &&
          (part as { type: string }).type === "text" &&
          "text" in part
        ) {
          return String((part as { text: unknown }).text ?? "");
        }
        return "";
      })
      .join("");
  }
  return "";
}

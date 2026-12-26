import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import {
  Annotation,
  END,
  MessagesAnnotation,
  START,
  StateGraph,
} from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { dishes, orderPreviews } from "@/db/schema";
import type { SafeUser } from "./auth";
import {
  addToCart,
  approveHighValueQuote,
  cancelOrder,
  CommerceError,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  suggestSubstitutions,
  trackOrder,
  viewCart,
} from "./commerce";
import { normalizeCity } from "./geo";
import {
  extractChatExclusions,
  findAllergenConflicts,
  sanitizeRestaurantText,
} from "./guardrails";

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
  console.error("LangGraph unexpected tool error:", err);
  return JSON.stringify({
    ok: false,
    error: "INTERNAL",
    message: "An unexpected error occurred while executing the tool.",
  });
}

const CONFIRM_POSITIVE =
  /\b(yes|yeah|yep|yup|confirm|confirmed|go ahead|place\s+(?:the\s+)?order|place\s+it|order\s+it|ok|okay|sure|proceed|haan|haa|theek\s+hai|kar\s+do|order\s+karo|approved?)\b/i;
const CONFIRM_NEGATIVE_OR_DEFERRAL =
  /\b(no|nope|nah|not\s+yet|cancel|stop|wait|hold\s+on|later|change|swap|instead|remove|modify|edit|don'?t|do\s+not|mat|once\s+you|when\s+you|if\s+you|find\s+a|suitable|recommend)\b/i;

/**
 * Deterministic check that the user's message is an affirmative approval
 * and NOT a deferral ("not yet"), rejection, or initial conditional request
 * ("Please place the order once you find...").
 */
export function isExplicitOrderConfirmation(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;
  if (CONFIRM_NEGATIVE_OR_DEFERRAL.test(cleaned)) return false;
  return CONFIRM_POSITIVE.test(cleaned);
}

/**
 * Verifies that an approval message was sent strictly AFTER the preview quote
 * in a subsequent conversational turn (at least one prior AIMessage before it,
 * not created in the same turn, and timestamp > previewCreatedAtMs when known).
 */
export function isPostPreviewUserApproval(params: {
  messages: BaseMessage[];
  latestHumanText: string;
  latestHumanSentAtMs?: number;
  previewCreatedAtMs?: number;
  previewedThisRun: boolean;
}): boolean {
  if (params.previewedThisRun) return false;
  if (!isExplicitOrderConfirmation(params.latestHumanText)) return false;

  // Must have a prior assistant message before the latest human message
  let lastHumanIdx = -1;
  for (let i = params.messages.length - 1; i >= 0; i--) {
    if (params.messages[i] instanceof HumanMessage) {
      lastHumanIdx = i;
      break;
    }
  }
  if (lastHumanIdx <= 0) return false;
  const hasPriorAssistant = params.messages
    .slice(0, lastHumanIdx)
    .some((m) => m instanceof AIMessage);
  if (!hasPriorAssistant) return false;

  if (
    typeof params.latestHumanSentAtMs === "number" &&
    typeof params.previewCreatedAtMs === "number" &&
    params.latestHumanSentAtMs <= params.previewCreatedAtMs
  ) {
    return false;
  }

  return true;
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
          nonveg_only: z.boolean().optional().describe("Filter strictly to non-veg dishes (when user diet is nonveg)"),
          jain_only: z.boolean().optional().describe("Filter strictly to Jain-friendly dishes"),
          max_price: z.number().optional().describe("Maximum dish price in INR"),
          price_band: z.number().int().min(1).max(4).optional().describe("Maximum restaurant price band (1 to 4)"),
          min_rating: z.number().optional().describe("Minimum restaurant rating"),
          max_eta_minutes: z.number().optional().describe("Maximum delivery ETA in minutes"),
          spice_level: z.number().int().min(0).max(5).optional().describe("Minimum spice level (0 = non-spicy, 1-5 mild to extra spicy)"),
          max_spice: z.number().int().min(0).max(5).optional().describe("Maximum spice level (0 = non-spicy, 1-5 mild to extra spicy)"),
          open_only: z.boolean().optional().describe("Only include open restaurants"),
          exclude_allergens: z
            .array(z.string())
            .optional()
            .describe("Additional allergens or ingredients to exclude (e.g. ['chicken', 'peanut'])"),
          limit: z.number().int().min(1).max(30).optional().describe("Max restaurants to return"),
          offset: z.number().int().min(0).optional().describe("Pagination offset"),
        }),
      }
    ),

    tool(
      async (args) => {
        try {
          return serializeResult(await suggestSubstitutions(user, args));
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "suggest_substitutions",
        description:
          "Find safe alternative dishes matching the user's diet, allergens, price range, and prep time when an item is unavailable or conflicts with restrictions.",
        schema: z.object({
          dish_id: z.string().optional().describe("Original dish ID if known"),
          dish_name: z.string().optional().describe("Original dish name requested"),
          restaurant_id: z.string().optional().describe("Preferred restaurant ID"),
          max_price: z.number().optional().describe("Maximum price cap in INR"),
          reason: z.string().optional().describe("Reason for substitution"),
          exclude_allergens: z
            .array(z.string())
            .optional()
            .describe("Additional allergens or ingredients to exclude"),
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
              exclude_allergens: args.exclude_allergens,
            })
          );
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "get_menu",
        description:
          "Fetch a restaurant's menu strictly filtered for the user's dietary and allergen profile.",
        schema: z.object({
          restaurant_id: z.string().min(1).describe("Restaurant ID (e.g. R001) or exact name"),
          query: z.string().optional().describe("Dish keyword"),
          max_price: z.number().optional().describe("Maximum dish price in INR"),
          max_spice: z.number().int().min(0).max(5).optional().describe("Maximum spice level (0 = non-spicy, 1-5)"),
          min_spice: z.number().int().min(0).max(5).optional().describe("Minimum spice level (0 = non-spicy, 1-5)"),
          exclude_allergens: z
            .array(z.string())
            .optional()
            .describe("Additional allergens or ingredients to exclude"),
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
          return serializeResult(
            await approveHighValueQuote(
              user,
              args.confirmation_id,
              args.expected_total
            )
          );
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "approve_high_value_quote",
        description:
          "Record server-verified consent for a quote exceeding ₹2,000 ONLY after the user explicitly approves the exact ₹ total.",
        schema: z.object({
          confirmation_id: z.string().min(1).describe("Quote confirmation ID from preview_order"),
          expected_total: z.number().min(1).describe("Exact total_amount in INR approved by the user"),
        }),
      }
    ),

    tool(
      async (args) => {
        try {
          return serializeResult(
            await placeOrder(user, { ...args, require_user_consent: true })
          );
        } catch (err) {
          return serializeError(err);
        }
      },
      {
        name: "place_order",
        description:
          "Place an order ONLY after showing preview_order summary and receiving explicit user confirmation. Orders above ₹2,000 require calling approve_high_value_quote first.",
        schema: z.object({
          confirmation_id: z.string().min(1).describe("Confirmation ID from preview_order"),
          high_value_confirmed: z.boolean().optional(),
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

const GenieGraphState = Annotation.Root({
  ...MessagesAnnotation.spec,
  previewedThisRun: Annotation<boolean>({
    reducer: (prev, next) => prev || next,
    default: () => false,
  }),
  toolTurnCount: Annotation<number>({
    reducer: (prev, next) => prev + next,
    default: () => 0,
  }),
  approvedToolCalls: Annotation<
    { id?: string; name: string; args: Record<string, unknown>; type?: "tool_call" }[]
  >({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  blockedToolMessages: Annotation<ToolMessage[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  hookAudit: Annotation<string[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
});

export interface PreHookBlockPayload {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  error: string;
  message: string;
}

/**
 * Sanitizes and normalizes tool call arguments before execution.
 */
export function sanitizeToolArgs(
  toolName: string,
  rawArgs: Record<string, unknown>
): Record<string, unknown> {
  const args = { ...rawArgs };

  if (typeof args.query === "string") {
    args.query = sanitizeRestaurantText(args.query).cleanText.slice(0, 120);
  }
  if (typeof args.cuisine === "string") {
    args.cuisine = sanitizeRestaurantText(args.cuisine).cleanText.slice(0, 60);
  }
  if (typeof args.dish_name === "string") {
    args.dish_name = sanitizeRestaurantText(args.dish_name).cleanText.slice(0, 120);
  }
  if (typeof args.reason === "string") {
    args.reason = sanitizeRestaurantText(args.reason).cleanText.slice(0, 160);
  }
  if (typeof args.restaurant_id === "string") {
    args.restaurant_id = args.restaurant_id.trim();
  }
  if (typeof args.dish_id === "string") {
    args.dish_id = args.dish_id.trim();
  }
  if (typeof args.city === "string" && args.city.trim()) {
    args.city = normalizeCity(args.city).city;
  }
  if (typeof args.limit === "number") {
    args.limit = Math.min(Math.max(Math.round(args.limit), 1), 30);
  }
  if (toolName === "add_to_cart" && typeof args.quantity === "number") {
    args.quantity = Math.min(Math.max(Math.round(args.quantity), 0), 50);
  }

  return args;
}

/**
 * Validates tool outputs after execution and adds guardrail metadata.
 */
export function applyPostToolHook(
  toolName: string,
  rawContent: string,
  user: SafeUser
): { content: string; previewSucceeded: boolean; auditNote: string } {
  let previewSucceeded = false;
  let auditNote = `post:${toolName}:ok`;

  try {
    const parsed = JSON.parse(rawContent) as Record<string, unknown>;

    if (toolName === "search_restaurants" && Array.isArray(parsed.restaurants)) {
      const restList = parsed.restaurants as unknown[];
      parsed.restaurants = restList.map((r) => {
        if (typeof r === "object" && r !== null && "description" in r) {
          const desc = String((r as { description: unknown }).description ?? "");
          const { cleanText } = sanitizeRestaurantText(desc);
          return { ...(r as Record<string, unknown>), description: cleanText };
        }
        return r;
      });
      auditNote = `post:${toolName}:sanitized(${restList.length})`;
    }

    if (
      toolName === "get_menu" &&
      typeof parsed.restaurant === "object" &&
      parsed.restaurant !== null &&
      "description" in parsed.restaurant
    ) {
      const rest = parsed.restaurant as Record<string, unknown>;
      rest.description = sanitizeRestaurantText(
        String(rest.description ?? "")
      ).cleanText;
      auditNote = `post:${toolName}:sanitized_menu`;
    }

    if (toolName === "preview_order" && typeof parsed.confirmation_id === "string") {
      previewSucceeded = true;
      auditNote = `post:${toolName}:confirmation_issued`;
    }

    if (
      (toolName === "add_to_cart" || toolName === "view_cart" || toolName === "preview_order") &&
      !parsed.error
    ) {
      const notices: string[] = [];
      if (parsed.requires_high_value_confirm === true) {
        notices.push(
          `High-value guardrail: total ₹${parsed.total_amount} exceeds ₹2,000 and requires explicit user re-confirmation.`
        );
      }
      if (parsed.over_budget === true) {
        notices.push(
          `Budget notice: total ₹${parsed.total_amount} exceeds user budget ₹${user.budget}.`
        );
      }
      if (notices.length > 0) {
        parsed._post_hook_notices = notices;
        auditNote = `post:${toolName}:budget_notice`;
      }
    }

    return {
      content: JSON.stringify(parsed),
      previewSucceeded,
      auditNote,
    };
  } catch {
    return { content: rawContent, previewSucceeded, auditNote };
  }
}

const DEFAULT_MODEL_FALLBACKS = [
  "gemini-3.5-flash-lite",
  "gemini-3-flash-preview",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash",
];

const modelCooldownUntil = new Map<string, number>();
const QUOTA_COOLDOWN_MS = 5 * 60 * 1000;
const MODEL_CALL_TIMEOUT_MS = 20_000;

export function getGeminiModelCandidates(): string[] {
  const configured = process.env.GEMINI_MODEL?.trim();
  const base = configured
    ? [configured, ...DEFAULT_MODEL_FALLBACKS]
    : DEFAULT_MODEL_FALLBACKS;
  const unique = [...new Set(base)];
  const now = Date.now();
  const ready = unique.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now);
  const cooling = unique.filter((m) => (modelCooldownUntil.get(m) ?? 0) > now);
  return [...ready, ...cooling];
}

export function isQuotaOrRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return (
    /\[429\s*\]|\b429\b|quota\s+exceeded|rate[- ]?limit|RESOURCE_EXHAUSTED|QuotaFailure/i.test(
      msg
    )
  );
}

function isRetryableModelTimeout(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /timed?\s*out|abort/i.test(msg);
}

export function formatFriendlyLlmError(err: unknown): string {
  if (isQuotaOrRateLimitError(err)) {
    return "Genie hit the temporary AI request limit right now. Please wait a moment and try again, or browse restaurants directly from the menu.";
  }
  return "Genie ran into a temporary issue generating a reply. Please try sending your message again.";
}

export async function invokeWithGeminiFallback<T>(
  runForModel: (modelName: string, signal: AbortSignal) => Promise<T>
): Promise<T> {
  const candidates = getGeminiModelCandidates();
  let lastError: unknown = null;

  for (const candidate of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODEL_CALL_TIMEOUT_MS);
    try {
      const result = await Promise.race([
        runForModel(candidate, controller.signal),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener(
            "abort",
            () => reject(new Error(`Model ${candidate} timed out`)),
            { once: true }
          );
        }),
      ]);
      modelCooldownUntil.delete(candidate);
      return result;
    } catch (err) {
      lastError = err;
      if (isQuotaOrRateLimitError(err) || isRetryableModelTimeout(err)) {
        modelCooldownUntil.set(candidate, Date.now() + QUOTA_COOLDOWN_MS);
        console.warn(
          `Gemini model ${candidate} failed (${isQuotaOrRateLimitError(err) ? "quota/429" : "timeout"}); falling back to next available model.`
        );
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

export function createGenieGraph(
  user: SafeUser,
  systemPrompt: string,
  apiKey: string,
  temperature = 0.2,
  streaming = true
) {
  const tools = createLangGraphTools(user);
  const toolNode = new ToolNode(tools);

  async function agentNode(state: typeof GenieGraphState.State) {
    const dietSummary =
      user.diet === "nonveg"
        ? "nonveg (veg, egg, and non-veg dishes are ALL allowed)"
        : user.diet === "eggetarian"
          ? "eggetarian (veg and egg dishes allowed; no non-veg)"
          : user.diet === "jain"
            ? "jain (strictly Jain-friendly veg dishes only)"
            : "veg (strictly vegetarian dishes only; no egg or non-veg)";
    const humanTexts = state.messages
      .filter((m): m is HumanMessage => m instanceof HumanMessage)
      .map((m) => extractTextFromChunkContent(m.content));
    const chatExclusions = extractChatExclusions(humanTexts);
    const allExclusions = [...new Set([...user.allergens, ...chatExclusions])];
    const liveProfileNote = `[LIVE AUTHORITATIVE USER PROFILE FOR THIS TURN — OVERRIDES ANY EARLIER REFUSALS IN CHAT HISTORY: diet=${dietSummary}; allergens_and_exclusions=${allExclusions.length > 0 ? allExclusions.join(", ") : "none"}; city=${user.city}; budget=₹${user.budget}]`;

    let lastHumanIdx = -1;
    for (let i = state.messages.length - 1; i >= 0; i--) {
      if (state.messages[i] instanceof HumanMessage) {
        lastHumanIdx = i;
        break;
      }
    }

    const messagesForLlm = state.messages.map((m, idx) => {
      if (idx !== lastHumanIdx) return m;
      const text = extractTextFromChunkContent(m.content);
      return new HumanMessage({
        content: `${liveProfileNote}\n\n${text}`,
      });
    });

    const response = await invokeWithGeminiFallback(async (modelName, signal) => {
      const llm = new ChatGoogleGenerativeAI({
        model: modelName,
        apiKey,
        temperature,
        streaming,
        maxOutputTokens: 900,
        maxRetries: 0,
      }).bindTools(tools);
      return llm.invoke([new SystemMessage(systemPrompt), ...messagesForLlm], {
        signal,
      });
    });
    return { messages: [response] };
  }

  async function preToolHookNode(state: typeof GenieGraphState.State) {
    const last = state.messages[state.messages.length - 1];
    if (!(last instanceof AIMessage) || !Array.isArray(last.tool_calls)) {
      return { approvedToolCalls: [], blockedToolMessages: [], hookAudit: [] };
    }

    const approvedCalls: {
      id?: string;
      name: string;
      args: Record<string, unknown>;
      type?: "tool_call";
    }[] = [];
    const blockedMessages: ToolMessage[] = [];
    const audits: string[] = [];

    if (state.toolTurnCount >= 4) {
      for (const tc of last.tool_calls) {
        blockedMessages.push(
          new ToolMessage({
            tool_call_id: tc.id ?? tc.name,
            name: tc.name,
            content: JSON.stringify({
              ok: false,
              error: "TOOL_TURN_LIMIT_REACHED",
              message:
                "Maximum tool calls reached for this turn. Stop calling tools and respond directly to the user with what you found so far.",
            }),
          })
        );
      }
      return {
        messages: blockedMessages,
        approvedToolCalls: [],
        blockedToolMessages: blockedMessages,
        toolTurnCount: 1,
        hookAudit: ["pre:tool_turn_limit_reached"],
      };
    }

    const humanTexts = state.messages
      .filter((m): m is HumanMessage => m instanceof HumanMessage)
      .map((m) => extractTextFromChunkContent(m.content));
    const chatExclusions = extractChatExclusions(humanTexts);

    for (const tc of last.tool_calls) {
      const sanitizedArgs = sanitizeToolArgs(
        tc.name,
        (tc.args ?? {}) as Record<string, unknown>
      );

      if (
        (tc.name === "search_restaurants" ||
          tc.name === "get_menu" ||
          tc.name === "suggest_substitutions") &&
        chatExclusions.length > 0
      ) {
        const existingExcl = Array.isArray(sanitizedArgs.exclude_allergens)
          ? sanitizedArgs.exclude_allergens.map((x) => String(x).trim()).filter(Boolean)
          : [];
        sanitizedArgs.exclude_allergens = [
          ...new Set([...existingExcl, ...chatExclusions]),
        ];
      }

      if (tc.name === "add_to_cart" && chatExclusions.length > 0) {
        const dishId = String(sanitizedArgs.dish_id ?? "").trim();
        if (dishId) {
          const db = getDb();
          const [dishRow] = await db
            .select()
            .from(dishes)
            .where(eq(dishes.id, dishId))
            .limit(1);
          if (dishRow) {
            const conflicts = findAllergenConflicts(
              chatExclusions,
              dishRow.allergens,
              dishRow.mayContainAllergens,
              dishRow.sharedEquipment,
              dishRow.name,
              dishRow.ingredientList
            );
            if (conflicts.length > 0) {
              blockedMessages.push(
                new ToolMessage({
                  tool_call_id: tc.id ?? tc.name,
                  name: tc.name,
                  content: JSON.stringify({
                    ok: false,
                    error: "PRE_TOOL_HOOK_ALLERGY_BLOCKED",
                    message: `Blocked by pre-tool hook: "${dishRow.name}" conflicts with chat-declared allergy/exclusion (${conflicts.join(", ")}). Suggest a safe alternative instead.`,
                  }),
                })
              );
              audits.push("pre:add_to_cart:blocked_chat_allergy");
              continue;
            }
          }
        }
      }

      if (tc.name === "approve_high_value_quote") {
        if (state.previewedThisRun) {
          blockedMessages.push(
            new ToolMessage({
              tool_call_id: tc.id ?? tc.name,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                error: "PRE_TOOL_HOOK_HIGH_VALUE_CONSENT_REQUIRED",
                message:
                  "Blocked by pre-tool hook: cannot approve >₹2,000 quote in the same turn as preview_order. Present the total to the user and wait for explicit approval in a new reply.",
              }),
            })
          );
          audits.push("pre:approve_high_value_quote:blocked_same_turn");
          continue;
        }

        const confId = String(sanitizedArgs.confirmation_id ?? "").trim();
        const db = getDb();
        const [quote] = confId
          ? await db
              .select()
              .from(orderPreviews)
              .where(
                and(
                  eq(orderPreviews.id, confId),
                  eq(orderPreviews.userId, user.id)
                )
              )
              .limit(1)
          : [];

        const latestHumanMsg = [...state.messages]
          .reverse()
          .find((m) => m instanceof HumanMessage);
        const latestHumanText = latestHumanMsg
          ? extractTextFromChunkContent(latestHumanMsg.content)
          : "";
        const sentAtMs =
          typeof latestHumanMsg?.additional_kwargs?.sentAtMs === "number"
            ? latestHumanMsg.additional_kwargs.sentAtMs
            : undefined;

        if (
          !quote ||
          !isPostPreviewUserApproval({
            messages: state.messages,
            latestHumanText,
            latestHumanSentAtMs: sentAtMs,
            previewCreatedAtMs: quote.createdAt.getTime(),
            previewedThisRun: state.previewedThisRun,
          })
        ) {
          blockedMessages.push(
            new ToolMessage({
              tool_call_id: tc.id ?? tc.name,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                error: "PRE_TOOL_HOOK_HIGH_VALUE_CONSENT_REQUIRED",
                message:
                  "Blocked by pre-tool hook: explicit user approval received AFTER the >₹2,000 quote preview is required before calling approve_high_value_quote.",
              }),
            })
          );
          audits.push("pre:approve_high_value_quote:blocked_missing_consent");
          continue;
        }
      }

      if (tc.name === "place_order") {
        if (state.previewedThisRun) {
          const payload = {
            ok: false,
            error: "PRE_TOOL_HOOK_BLOCKED",
            message:
              "Blocked by pre-tool hook: preview_order was called in this turn. Present the summary to the user and wait for their confirmation before calling place_order.",
          };
          blockedMessages.push(
            new ToolMessage({
              tool_call_id: tc.id ?? tc.name,
              name: tc.name,
              content: JSON.stringify(payload),
            })
          );
          audits.push("pre:place_order:blocked_same_turn");
          continue;
        }

        const confId = String(sanitizedArgs.confirmation_id ?? "").trim();
        if (!confId) {
          blockedMessages.push(
            new ToolMessage({
              tool_call_id: tc.id ?? tc.name,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                error: "PRE_TOOL_HOOK_BLOCKED",
                message:
                  "Blocked by pre-tool hook: confirmation_id from preview_order is required.",
              }),
            })
          );
          audits.push("pre:place_order:missing_confirmation_id");
          continue;
        }

        const db = getDb();
        const [preview] = await db
          .select()
          .from(orderPreviews)
          .where(
            and(
              eq(orderPreviews.id, confId),
              eq(orderPreviews.userId, user.id)
            )
          )
          .limit(1);

        if (
          preview &&
          preview.requiresHighValueConfirm &&
          !preview.highValueApprovedAt
        ) {
          blockedMessages.push(
            new ToolMessage({
              tool_call_id: tc.id ?? tc.name,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                error: "PRE_TOOL_HOOK_HIGH_VALUE",
                message: `Blocked by pre-tool hook: total ₹${preview.totalAmount} exceeds ₹2,000 and lacks server-verified consent. Confirm the ₹${preview.totalAmount} total with the user, then call approve_high_value_quote before place_order.`,
              }),
            })
          );
          audits.push("pre:place_order:blocked_high_value");
          continue;
        }

        const latestHumanMsg = [...state.messages]
          .reverse()
          .find((m) => m instanceof HumanMessage);
        const latestHumanText = latestHumanMsg
          ? extractTextFromChunkContent(latestHumanMsg.content)
          : "";
        const sentAtMs =
          typeof latestHumanMsg?.additional_kwargs?.sentAtMs === "number"
            ? latestHumanMsg.additional_kwargs.sentAtMs
            : undefined;

        if (preview && !preview.userConfirmedAt) {
          if (
            !isPostPreviewUserApproval({
              messages: state.messages,
              latestHumanText,
              latestHumanSentAtMs: sentAtMs,
              previewCreatedAtMs: preview.createdAt.getTime(),
              previewedThisRun: state.previewedThisRun,
            })
          ) {
            blockedMessages.push(
              new ToolMessage({
                tool_call_id: tc.id ?? tc.name,
                name: tc.name,
                content: JSON.stringify({
                  ok: false,
                  error: "PRE_TOOL_HOOK_CONSENT_REQUIRED",
                  message:
                    "Blocked by pre-tool hook: order placement requires an explicit affirmative user message sent AFTER preview_order.",
                }),
              })
            );
            audits.push("pre:place_order:blocked_missing_consent");
            continue;
          }

          await db
            .update(orderPreviews)
            .set({ userConfirmedAt: new Date() })
            .where(eq(orderPreviews.id, preview.id));
        }
      }

      approvedCalls.push({
        id: tc.id,
        name: tc.name,
        args: sanitizedArgs,
        type: "tool_call",
      });
      audits.push(`pre:${tc.name}:approved`);
    }

    if (approvedCalls.length === 0) {
      return {
        messages: blockedMessages,
        approvedToolCalls: [],
        blockedToolMessages: blockedMessages,
        toolTurnCount: 1,
        hookAudit: audits,
      };
    }

    return {
      approvedToolCalls: approvedCalls,
      blockedToolMessages: blockedMessages,
      toolTurnCount: 1,
      hookAudit: audits,
    };
  }

  async function toolsExecNode(state: typeof GenieGraphState.State) {
    const res = (await toolNode.invoke({
      messages: [
        new AIMessage({
          content: "",
          tool_calls: state.approvedToolCalls,
        }),
      ],
    })) as { messages: ToolMessage[] };
    const extra = state.blockedToolMessages ?? [];
    return {
      messages: [...res.messages, ...extra],
      approvedToolCalls: [],
      blockedToolMessages: [],
    };
  }

  async function postToolHookNode(state: typeof GenieGraphState.State) {
    const trailingToolMsgs: ToolMessage[] = [];
    for (let i = state.messages.length - 1; i >= 0; i--) {
      const m = state.messages[i];
      if (m instanceof ToolMessage) {
        trailingToolMsgs.unshift(m);
      } else {
        break;
      }
    }

    let previewSucceeded = false;
    const audits: string[] = [];
    const patchedMessages: ToolMessage[] = [];

    for (const tm of trailingToolMsgs) {
      const raw =
        typeof tm.content === "string"
          ? tm.content
          : JSON.stringify(tm.content);
      const result = applyPostToolHook(tm.name ?? "tool", raw, user);
      if (result.previewSucceeded) previewSucceeded = true;
      audits.push(result.auditNote);

      if (result.content !== raw) {
        patchedMessages.push(
          new ToolMessage({
            id: tm.id,
            tool_call_id: tm.tool_call_id,
            name: tm.name,
            content: result.content,
          })
        );
      }
    }

    return {
      ...(patchedMessages.length > 0 ? { messages: patchedMessages } : {}),
      previewedThisRun: previewSucceeded,
      hookAudit: audits,
    };
  }

  function routeAfterAgent(state: typeof GenieGraphState.State) {
    const last = state.messages[state.messages.length - 1];
    if (
      last instanceof AIMessage &&
      Array.isArray(last.tool_calls) &&
      last.tool_calls.length > 0
    ) {
      return "pre_tool_hook";
    }
    return END;
  }

  function routeAfterPreHook(state: typeof GenieGraphState.State) {
    if (state.approvedToolCalls.length > 0) {
      return "tools";
    }
    return "agent";
  }

  const workflow = new StateGraph(GenieGraphState)
    .addNode("agent", agentNode)
    .addNode("pre_tool_hook", preToolHookNode)
    .addNode("tools", toolsExecNode)
    .addNode("post_tool_hook", postToolHookNode)
    .addEdge(START, "agent")
    .addConditionalEdges("agent", routeAfterAgent, ["pre_tool_hook", END])
    .addConditionalEdges("pre_tool_hook", routeAfterPreHook, ["tools", "agent"])
    .addEdge("tools", "post_tool_hook")
    .addEdge("post_tool_hook", "agent");

  return workflow.compile();
}

export interface ChatHistoryMessage {
  role: string;
  content: string;
  createdAtMs?: number;
  toolInvocations?: {
    toolName: string;
    state: string;
    args?: unknown;
    result?: unknown;
  }[];
}

export function toLangChainMessages(messages: ChatHistoryMessage[]): BaseMessage[] {
  return messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => {
      if (m.role === "user") {
        return new HumanMessage({
          content: m.content || "",
          ...(typeof m.createdAtMs === "number"
            ? { additional_kwargs: { sentAtMs: m.createdAtMs } }
            : {}),
        });
      }

      let text = m.content || "";
      if (Array.isArray(m.toolInvocations) && m.toolInvocations.length > 0) {
        const summaries: string[] = [];
        for (const inv of m.toolInvocations) {
          if (inv.state !== "result" || typeof inv.result !== "object" || inv.result === null) {
            continue;
          }
          const res = inv.result as Record<string, unknown>;
          if (inv.toolName === "preview_order" && typeof res.confirmation_id === "string") {
            summaries.push(
              `[preview_order confirmation_id=${res.confirmation_id}, total=₹${res.total_amount}, requires_high_value_confirm=${Boolean(res.requires_high_value_confirm)}]`
            );
          } else if (inv.toolName === "place_order" && typeof res.order_id === "string") {
            summaries.push(`[place_order order_id=${res.order_id}]`);
          }
        }
        if (summaries.length > 0) {
          text = `${text}\n\n${summaries.join(" ")}`.trim();
        }
      }
      return new AIMessage(text);
    });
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

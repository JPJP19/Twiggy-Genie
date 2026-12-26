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
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { dishes, orderPreviews } from "@/db/schema";
import type { SafeUser } from "./auth";
import { CommerceError } from "./commerce";
import { normalizeCity } from "./geo";
import {
  extractChatExclusions,
  findAllergenConflicts,
  sanitizeRestaurantText,
} from "./guardrails";
import { createTwiggyMcpServer, TWIGGY_TOOL_DEFS } from "./mcp-server";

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

export function isExplicitUnverifiedRiskAck(
  messages: BaseMessage[],
  latestHumanText: string
): boolean {
  const trimmed = latestHumanText.trim();
  if (!trimmed) return false;

  let lastHumanIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i] instanceof HumanMessage) {
      lastHumanIdx = i;
      break;
    }
  }
  if (lastHumanIdx <= 0) return false;

  let warnedByAssistant = false;
  for (let i = lastHumanIdx - 1; i >= 0; i--) {
    const m = messages[i];
    if (m instanceof AIMessage) {
      const aiText = extractTextFromChunkContent(m.content);
      if (
        /unverified|cross[- ]?contamination|cross[- ]?contact|cannot\s+verify/i.test(
          aiText
        )
      ) {
        warnedByAssistant = true;
        break;
      }
    }
  }
  if (!warnedByAssistant) return false;

  if (
    /\b(acknowledge|accept(\s+the)?\s+risk|take(\s+the)?\s+risk|add\s+anyway|proceed\s+anyway|still\s+add|order\s+anyway|okay\s+with\s+unverified)\b/i.test(
      trimmed
    )
  ) {
    return true;
  }
  return isExplicitOrderConfirmation(trimmed);
}

/**
 * Creates LangGraph tools backed by an in-process MCP Client <-> McpServer pair
 * over InMemoryTransport so Genie uses the exact same tool contracts, Zod
 * input/output schemas, and scope assertions as external MCP clients.
 * Default connections strictly omit `mcp:consent` so confirmation/high-value
 * consent tools can only run through the pre-tool-hook-gated consent bridge.
 */
export function createLangGraphTools(
  user: SafeUser,
  options?: { grantConsentScope?: boolean }
) {
  let clientPromise: Promise<Client> | null = null;
  const grantConsent = options?.grantConsentScope === true;

  function getConnectedMcpClient(): Promise<Client> {
    if (!clientPromise) {
      clientPromise = (async () => {
        const baseScopes =
          Array.isArray(user.scopes) && user.scopes.length > 0
            ? user.scopes.filter((s) => s !== "mcp:consent")
            : ["mcp:read", "mcp:write"];
        const mcpUser: SafeUser = {
          ...user,
          scopes: grantConsent
            ? [...new Set([...baseScopes, "mcp:consent"])]
            : baseScopes.length > 0
              ? baseScopes
              : ["mcp:read", "mcp:write"],
        };
        const server = createTwiggyMcpServer(mcpUser);
        const client = new Client({
          name: "twiggy-genie-langgraph",
          version: "1.1.0",
        });
        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        await Promise.all([
          server.connect(serverTransport),
          client.connect(clientTransport),
        ]);
        return client;
      })();
    }
    return clientPromise;
  }

  async function invokeMcpTool(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<string> {
    try {
      const client = await getConnectedMcpClient();
      const res = await client.callTool({
        name: toolName,
        arguments: args,
      });
      const content = Array.isArray(res.content)
        ? (res.content as { type: string; text?: string }[])
        : [];
      const text = content.find((c) => c.type === "text")?.text ?? "{}";
      if (res.isError) {
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          return JSON.stringify({ ok: false, ...parsed });
        } catch {
          return JSON.stringify({
            ok: false,
            error: "MCP_TOOL_ERROR",
            message: text || `Tool ${toolName} returned an error.`,
          });
        }
      }
      return text;
    } catch (err) {
      return serializeError(err);
    }
  }

  return (
    Object.entries(TWIGGY_TOOL_DEFS) as [
      keyof typeof TWIGGY_TOOL_DEFS,
      (typeof TWIGGY_TOOL_DEFS)[keyof typeof TWIGGY_TOOL_DEFS],
    ][]
  ).map(([name, def]) =>
    tool(
      async (args) => invokeMcpTool(name, (args ?? {}) as Record<string, unknown>),
      {
        name,
        description: def.description,
        schema: z.object(def.inputSchema),
      }
    )
  );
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
      if (Array.isArray(parsed.allergy_warnings) && parsed.allergy_warnings.length > 0) {
        for (const warn of parsed.allergy_warnings) {
          notices.push(String(warn));
        }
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
  "gemini-3.1-flash-lite",
  "gemini-3.1-flash-lite-preview",
  "gemini-3.5-flash-lite",
  "gemini-3-flash-preview",
];

const modelCooldownUntil = new Map<string, number>();
const QUOTA_COOLDOWN_MS = 45_000;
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
        if (isQuotaOrRateLimitError(err)) {
          modelCooldownUntil.set(candidate, Date.now() + QUOTA_COOLDOWN_MS);
        }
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
  const tools = createLangGraphTools(user, { grantConsentScope: false });
  const toolNode = new ToolNode(tools);
  const consentToolNode = new ToolNode(
    createLangGraphTools(user, { grantConsentScope: true })
  );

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

      if (tc.name === "acknowledge_allergen_risk") {
        const hasAnyAllergy = user.allergens.length > 0 || chatExclusions.length > 0;
        if (!hasAnyAllergy || !isExplicitUnverifiedRiskAck(state.messages, latestHumanText)) {
          blockedMessages.push(
            new ToolMessage({
              tool_call_id: tc.id ?? tc.name,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                error: "PRE_TOOL_HOOK_UNVERIFIED_ACK_REQUIRED",
                message:
                  "Blocked by pre-tool hook: warn the user about unverified cross-contamination and ingredient records in a previous turn and wait for explicit user acknowledgement before calling acknowledge_allergen_risk.",
              }),
            })
          );
          audits.push("pre:acknowledge_allergen_risk:blocked_missing_consent");
          continue;
        }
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

      if (
        tc.name === "confirm_order_quote" ||
        tc.name === "approve_high_value_quote"
      ) {
        if (state.previewedThisRun) {
          blockedMessages.push(
            new ToolMessage({
              tool_call_id: tc.id ?? tc.name,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                error: "PRE_TOOL_HOOK_CONSENT_REQUIRED",
                message: `Blocked by pre-tool hook: cannot call ${tc.name} in the same turn as preview_order. Present the quote and total to the user and wait for explicit approval in a new reply.`,
              }),
            })
          );
          audits.push(`pre:${tc.name}:blocked_same_turn`);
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
                error: "PRE_TOOL_HOOK_CONSENT_REQUIRED",
                message: `Blocked by pre-tool hook: explicit user approval received AFTER preview_order is required before calling ${tc.name}.`,
              }),
            })
          );
          audits.push(`pre:${tc.name}:blocked_missing_consent`);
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

        if (preview && !preview.userConfirmedAt) {
          blockedMessages.push(
            new ToolMessage({
              tool_call_id: tc.id ?? tc.name,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                error: "PRE_TOOL_HOOK_CONSENT_REQUIRED",
                message: isPostPreviewUserApproval({
                  messages: state.messages,
                  latestHumanText,
                  latestHumanSentAtMs: sentAtMs,
                  previewCreatedAtMs: preview.createdAt.getTime(),
                  previewedThisRun: state.previewedThisRun,
                })
                  ? `Call confirm_order_quote(confirmation_id="${preview.id}", expected_total=${preview.totalAmount}) first to record user quote consent before place_order.`
                  : "Blocked by pre-tool hook: order placement requires an explicit affirmative user message sent AFTER preview_order.",
              }),
            })
          );
          audits.push("pre:place_order:blocked_missing_consent");
          continue;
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
    const consentCalls = state.approvedToolCalls.filter(
      (c) =>
        c.name === "confirm_order_quote" ||
        c.name === "approve_high_value_quote" ||
        c.name === "acknowledge_allergen_risk"
    );
    const regularCalls = state.approvedToolCalls.filter(
      (c) =>
        c.name !== "confirm_order_quote" &&
        c.name !== "approve_high_value_quote" &&
        c.name !== "acknowledge_allergen_risk"
    );

    const outMessages: ToolMessage[] = [];
    if (regularCalls.length > 0) {
      const res = (await toolNode.invoke({
        messages: [
          new AIMessage({
            content: "",
            tool_calls: regularCalls,
          }),
        ],
      })) as { messages: ToolMessage[] };
      outMessages.push(...res.messages);
    }
    if (consentCalls.length > 0) {
      const res = (await consentToolNode.invoke({
        messages: [
          new AIMessage({
            content: "",
            tool_calls: consentCalls,
          }),
        ],
      })) as { messages: ToolMessage[] };
      outMessages.push(...res.messages);
    }

    const extra = state.blockedToolMessages ?? [];
    return {
      messages: [...outMessages, ...extra],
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

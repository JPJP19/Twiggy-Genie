import crypto from "crypto";
import {
  createDataStreamResponse,
  formatDataStreamPart,
  type JSONValue,
  type Message,
} from "ai";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { chatMessages, conversations } from "@/db/schema";
import { resolveUserFromRequest } from "@/lib/auth";
import { getUserPreferenceMemory, viewCart } from "@/lib/commerce";
import {
  createGenieGraph,
  extractTextFromChunkContent,
  formatFriendlyLlmError,
  toLangChainMessages,
  type ChatHistoryMessage,
} from "@/lib/genie-langgraph";
import { buildGenieSystemPrompt } from "@/lib/genie-prompt";
import type { LanguagePreference } from "@/lib/languages";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { getLiveWeatherSuggestion } from "@/lib/suggestions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function parseToolOutput(raw: unknown): JSONValue {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as JSONValue;
    } catch {
      return raw;
    }
  }
  if (typeof raw === "object" && raw !== null && "content" in raw) {
    const content = (raw as { content: unknown }).content;
    if (typeof content === "string") {
      try {
        return JSON.parse(content) as JSONValue;
      } catch {
        return content;
      }
    }
  }
  return (raw ?? null) as JSONValue;
}

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const ip = getClientIp(req);
  const rl = await checkRateLimit(`chat:${user.id}:${ip}`, 40, 60 * 1000);
  if (!rl.allowed) {
    return new Response(
      JSON.stringify({ error: "Rate limit exceeded. Please wait briefly." }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": String(rl.retryAfterSeconds),
        },
      }
    );
  }

  const apiKey =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey) {
    return new Response(
      JSON.stringify({
        error: "GEMINI_API_KEY is not configured on the server.",
      }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  const body = (await req.json()) as {
    messages?: (Message & ChatHistoryMessage)[];
    language?: LanguagePreference;
    conversationId?: string | null;
  };
  const clientMessages = (body.messages ?? []).slice(-30);
  if (clientMessages.some((m) => (m.content?.length ?? 0) > 4000)) {
    return new Response(
      JSON.stringify({ error: "Message exceeds maximum length (4000 chars)." }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const languagePref: LanguagePreference =
    body.language === "regional" || body.language === "hinglish"
      ? body.language
      : "english";

  const db = getDb();
  let convId = body.conversationId?.trim() || "";
  let hadExistingConv = false;

  if (convId) {
    const [existing] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, convId), eq(conversations.userId, user.id)))
      .limit(1);
    if (existing) {
      hadExistingConv = true;
    } else {
      convId = "";
    }
  }

  const lastUserMsg = [...clientMessages]
    .reverse()
    .find((m) => m.role === "user");
  if (!lastUserMsg || !lastUserMsg.content?.trim()) {
    return new Response(
      JSON.stringify({ error: "A user message is required." }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // Load server-authoritative history before appending the new user message.
  let authoritativeHistory: ChatHistoryMessage[] = [];
  if (hadExistingConv) {
    const stored = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.conversationId, convId))
      .orderBy(asc(chatMessages.createdAt));

    authoritativeHistory = stored.map((m) => ({
      role: m.role,
      content: m.content,
      createdAtMs: m.createdAt.getTime(),
      toolInvocations:
        (m.toolInvocations as ChatHistoryMessage["toolInvocations"]) ?? [],
    }));
  }

  if (!convId) {
    convId = `conv_${crypto.randomUUID()}`;
    await db.insert(conversations).values({
      id: convId,
      userId: user.id,
      title: lastUserMsg.content.trim().slice(0, 60) || "New Chat",
    });
  } else {
    const [convRow] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, convId))
      .limit(1);
    await db
      .update(conversations)
      .set({
        updatedAt: new Date(),
        ...(convRow?.title === "New Chat"
          ? { title: lastUserMsg.content.trim().slice(0, 60) || "New Chat" }
          : {}),
      })
      .where(eq(conversations.id, convId));
  }

  const userMsgId = lastUserMsg.id || `msg_${crypto.randomUUID()}`;
  const userSentAt = new Date();
  await db
    .insert(chatMessages)
    .values({
      id: userMsgId,
      conversationId: convId,
      role: "user",
      content: lastUserMsg.content,
      toolInvocations: [],
      createdAt: userSentAt,
    })
    .onConflictDoNothing();

  const effectiveMessages: ChatHistoryMessage[] = [
    ...authoritativeHistory,
    { role: "user", content: lastUserMsg.content, createdAtMs: userSentAt.getTime() },
  ];

  const [cart, memory, weather] = await Promise.all([
    viewCart(user),
    getUserPreferenceMemory(user.id),
    getLiveWeatherSuggestion(user.city, user.lat, user.lng),
  ]);

  const systemPrompt = buildGenieSystemPrompt(
    user,
    cart,
    memory,
    languagePref,
    weather
  );
  const graph = createGenieGraph(user, systemPrompt, apiKey, 0.2);
  const lcMessages = toLangChainMessages(effectiveMessages);

  return createDataStreamResponse({
    execute: async (dataStream) => {
      const abortController = new AbortController();
      const deadlineTimer = setTimeout(() => abortController.abort(), 48_000);
      const eventStream = graph.streamEvents(
        { messages: lcMessages },
        {
          version: "v2",
          recursionLimit: 30,
          signal: abortController.signal,
        }
      );

      let assistantText = "";
      const toolRecords = new Map<
        string,
        {
          toolCallId: string;
          toolName: string;
          args: Record<string, JSONValue>;
          state: "call" | "result";
          result?: JSONValue;
        }
      >();

      try {
        for await (const ev of eventStream) {
          if (ev.event === "on_chat_model_stream") {
            const text = extractTextFromChunkContent(ev.data?.chunk?.content);
            if (text) {
              assistantText += text;
              dataStream.write(formatDataStreamPart("text", text));
            }
          } else if (ev.event === "on_tool_start") {
            const rawInput = ev.data?.input;
            let parsedArgs: Record<string, JSONValue> = {};
            if (typeof rawInput === "string") {
              try {
                parsedArgs = JSON.parse(rawInput) as Record<string, JSONValue>;
              } catch {
                parsedArgs = {};
              }
            } else if (typeof rawInput === "object" && rawInput !== null) {
              parsedArgs = rawInput as Record<string, JSONValue>;
            }
            toolRecords.set(ev.run_id, {
              toolCallId: ev.run_id,
              toolName: ev.name,
              args: parsedArgs,
              state: "call",
            });
            dataStream.write(
              formatDataStreamPart("tool_call", {
                toolCallId: ev.run_id,
                toolName: ev.name,
                args: parsedArgs,
              })
            );
          } else if (ev.event === "on_tool_end") {
            const parsedResult = parseToolOutput(ev.data?.output);
            const rec = toolRecords.get(ev.run_id);
            if (rec) {
              rec.state = "result";
              rec.result = parsedResult;
            }
            dataStream.write(
              formatDataStreamPart("tool_result", {
                toolCallId: ev.run_id,
                result: parsedResult,
              })
            );
          } else if (ev.event === "on_chain_end" && ev.name === "pre_tool_hook") {
            const output = ev.data?.output as
              | {
                  blockedToolMessages?: {
                    tool_call_id?: string;
                    name?: string;
                    content?: unknown;
                  }[];
                }
              | undefined;
            const blocked = output?.blockedToolMessages ?? [];
            for (const b of blocked) {
              const callId = b.tool_call_id || `pre_${ev.run_id}`;
              const parsedResult = parseToolOutput(b.content);
              toolRecords.set(callId, {
                toolCallId: callId,
                toolName: b.name || "pre_tool_hook",
                args: {},
                state: "result",
                result: parsedResult,
              });
              dataStream.write(
                formatDataStreamPart("tool_call", {
                  toolCallId: callId,
                  toolName: b.name || "pre_tool_hook",
                  args: {},
                })
              );
              dataStream.write(
                formatDataStreamPart("tool_result", {
                  toolCallId: callId,
                  result: parsedResult,
                })
              );
            }
          }
        }
      } catch (streamErr) {
        if (toolRecords.size === 0 && !assistantText.trim()) {
          throw streamErr;
        }
        console.warn("Chat stream ended early after tool results:", streamErr);
        if (!assistantText.trim()) {
          const fallbackText =
            "Here are the matching dishes I found — you can tap **+ Add** on any card above to add items to your cart.";
          assistantText = fallbackText;
          dataStream.write(formatDataStreamPart("text", fallbackText));
        }
      } finally {
        clearTimeout(deadlineTimer);
      }

      if (assistantText || toolRecords.size > 0) {
        await db.insert(chatMessages).values({
          id: `msg_${crypto.randomUUID()}`,
          conversationId: convId,
          role: "assistant",
          content: assistantText,
          toolInvocations: [...toolRecords.values()],
        });
        await db
          .update(conversations)
          .set({ updatedAt: new Date() })
          .where(eq(conversations.id, convId));
      }

      dataStream.write(
        formatDataStreamPart("finish_message", {
          finishReason: "stop",
        })
      );
    },
    onError: (err) => {
      console.error("LangGraph chat error:", err);
      return formatFriendlyLlmError(err);
    },
  });
}

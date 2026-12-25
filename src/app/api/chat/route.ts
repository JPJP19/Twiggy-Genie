import crypto from "crypto";
import {
  createDataStreamResponse,
  formatDataStreamPart,
  type JSONValue,
  type Message,
} from "ai";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { chatMessages, conversations } from "@/db/schema";
import { resolveUserFromRequest } from "@/lib/auth";
import { getUserPreferenceMemory, viewCart } from "@/lib/commerce";
import {
  createGenieGraph,
  extractTextFromChunkContent,
  toLangChainMessages,
  type ChatHistoryMessage,
} from "@/lib/genie-langgraph";
import { buildGenieSystemPrompt } from "@/lib/genie-prompt";
import type { LanguagePreference } from "@/lib/languages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  const messages = body.messages ?? [];
  const languagePref: LanguagePreference =
    body.language === "regional" || body.language === "hinglish"
      ? body.language
      : "english";

  const db = getDb();
  let convId = body.conversationId?.trim() || "";
  if (convId) {
    const [existing] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, convId), eq(conversations.userId, user.id)))
      .limit(1);
    if (!existing) {
      convId = "";
    }
  }

  const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
  if (!convId) {
    convId = `conv_${crypto.randomUUID()}`;
    await db.insert(conversations).values({
      id: convId,
      userId: user.id,
      title: lastUserMsg?.content?.trim().slice(0, 60) || "New Chat",
    });
  } else if (lastUserMsg?.content) {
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

  if (lastUserMsg) {
    const userMsgId = lastUserMsg.id || `msg_${crypto.randomUUID()}`;
    await db
      .insert(chatMessages)
      .values({
        id: userMsgId,
        conversationId: convId,
        role: "user",
        content: lastUserMsg.content || "",
        toolInvocations: [],
      })
      .onConflictDoNothing();
  }

  const [cart, memory] = await Promise.all([
    viewCart(user),
    getUserPreferenceMemory(user.id),
  ]);

  const systemPrompt = buildGenieSystemPrompt(user, cart, memory, languagePref);
  const graph = createGenieGraph(user, systemPrompt, apiKey, 0.2);
  const lcMessages = toLangChainMessages(messages);

  return createDataStreamResponse({
    execute: async (dataStream) => {
      const eventStream = graph.streamEvents(
        { messages: lcMessages },
        { version: "v2", recursionLimit: 40 }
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
      return err instanceof Error ? err.message : "Chat failed.";
    },
  });
}

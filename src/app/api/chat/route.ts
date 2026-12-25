import {
  createDataStreamResponse,
  formatDataStreamPart,
  type JSONValue,
  type Message,
} from "ai";
import { resolveUserFromRequest } from "@/lib/auth";
import { getUserPreferenceMemory, viewCart } from "@/lib/commerce";
import {
  createGenieGraph,
  extractTextFromChunkContent,
  toLangChainMessages,
} from "@/lib/genie-langgraph";
import { buildGenieSystemPrompt } from "@/lib/genie-prompt";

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

  const body = (await req.json()) as { messages?: Message[] };
  const messages = body.messages ?? [];

  const [cart, memory] = await Promise.all([
    viewCart(user),
    getUserPreferenceMemory(user.id),
  ]);

  const systemPrompt = buildGenieSystemPrompt(user, cart, memory);
  const graph = createGenieGraph(user, systemPrompt, apiKey, 0.2);
  const lcMessages = toLangChainMessages(messages);

  return createDataStreamResponse({
    execute: async (dataStream) => {
      const eventStream = graph.streamEvents(
        { messages: lcMessages },
        { version: "v2", recursionLimit: 18 }
      );

      for await (const ev of eventStream) {
        if (ev.event === "on_chat_model_stream") {
          const text = extractTextFromChunkContent(ev.data?.chunk?.content);
          if (text) {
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
          dataStream.write(
            formatDataStreamPart("tool_call", {
              toolCallId: ev.run_id,
              toolName: ev.name,
              args: parsedArgs,
            })
          );
        } else if (ev.event === "on_tool_end") {
          dataStream.write(
            formatDataStreamPart("tool_result", {
              toolCallId: ev.run_id,
              result: parseToolOutput(ev.data?.output),
            })
          );
        }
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

import { HumanMessage } from "@langchain/core/messages";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveUserFromRequest } from "@/lib/auth";
import { searchRestaurants } from "@/lib/commerce";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const photoSchema = z.object({
  imageBase64: z.string().min(10).max(6_000_000),
  mimeType: z
    .enum(["image/jpeg", "image/png", "image/webp"])
    .default("image/jpeg"),
  note: z.string().max(300).optional(),
});

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const ip = getClientIp(req);
  const rl = checkRateLimit(`photo:${ip}`, 15, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many image uploads. Retry shortly." },
      { status: 429 }
    );
  }

  const apiKey =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "GEMINI_API_KEY is not configured." },
      { status: 500 }
    );
  }

  try {
    const body = await req.json();
    const parsed = photoSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid image payload." },
        { status: 400 }
      );
    }

    const modelName = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
    const llm = new ChatGoogleGenerativeAI({
      model: modelName,
      apiKey,
      temperature: 0.1,
      maxRetries: 1,
    });

    const dataUrl = `data:${parsed.data.mimeType};base64,${parsed.data.imageBase64}`;
    const visionMsg = new HumanMessage({
      content: [
        {
          type: "text",
          text: `Identify the Indian or restaurant dish/cuisine shown in this photo (menu photo, dish screenshot, or recipe). Reply strictly as JSON with keys: {"dish_keywords": ["keyword1", "keyword2"], "cuisine": "optional cuisine", "summary": "1 short sentence describing what you see"}. ${parsed.data.note ? `User note: ${parsed.data.note}` : ""}`,
        },
        {
          type: "image_url",
          image_url: { url: dataUrl },
        },
      ],
    });

    const reply = await llm.invoke([visionMsg]);
    const rawText =
      typeof reply.content === "string"
        ? reply.content
        : JSON.stringify(reply.content);

    let extracted = {
      dish_keywords: [] as string[],
      cuisine: undefined as string | undefined,
      summary: "Scanned your photo for matching dishes.",
    };
    const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
    if (jsonMatch) {
      try {
        const obj = JSON.parse(jsonMatch[0]) as {
          dish_keywords?: unknown;
          cuisine?: unknown;
          summary?: unknown;
        };
        extracted = {
          dish_keywords: Array.isArray(obj.dish_keywords)
            ? obj.dish_keywords.map((k) => String(k)).slice(0, 4)
            : [],
          cuisine: typeof obj.cuisine === "string" ? obj.cuisine : undefined,
          summary:
            typeof obj.summary === "string"
              ? obj.summary
              : extracted.summary,
        };
      } catch {
        // ignore JSON parse errors and fallback to keyword query
      }
    }

    const queryTerm =
      extracted.dish_keywords[0] || extracted.cuisine || undefined;
    let searchResult = await searchRestaurants(user, {
      query: queryTerm,
      open_only: true,
      limit: 4,
    });

    if (searchResult.count === 0 && extracted.cuisine) {
      searchResult = await searchRestaurants(user, {
        cuisine: extracted.cuisine,
        open_only: true,
        limit: 4,
      });
    }

    return NextResponse.json({
      detected: extracted,
      search_result: searchResult,
    });
  } catch (error) {
    console.error("Photo-to-cart error:", error);
    return NextResponse.json(
      { error: "Failed to analyze photo." },
      { status: 500 }
    );
  }
}

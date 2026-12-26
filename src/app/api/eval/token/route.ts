import crypto from "crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { createBearerToken } from "@/lib/auth";
import { geocodeAddress, normalizeCity } from "@/lib/geo";
import { normalizeAllergenList, normalizeDiet } from "@/lib/guardrails";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const evalTokenSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).default("veg"),
  allergens: z.array(z.string()).default([]),
  city: z.string().default("Bengaluru"),
  budget: z.number().int().positive().max(100000).default(500),
  address: z.string().optional(),
  name: z.string().optional(),
});

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`eval_token:${ip}`, 120, 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Evaluation token quota exceeded. Retry shortly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const body = await req.json();
    const parsed = evalTokenSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid eval profile payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const db = getDb();
    const cityInfo = normalizeCity(parsed.data.city);
    const address = parsed.data.address?.trim() || cityInfo.defaultAddress;
    const coords = geocodeAddress(cityInfo.city, address);
    const userId = `eval_${crypto.randomUUID()}`;
    const diet = normalizeDiet(parsed.data.diet);
    const allergens = normalizeAllergenList(parsed.data.allergens);

    await db.insert(users).values({
      id: userId,
      email: null,
      passwordHash: null,
      name: parsed.data.name?.trim() || `Eval User (${cityInfo.city})`,
      address,
      city: cityInfo.city,
      lat: coords.lat,
      lng: coords.lng,
      diet,
      allergens,
      budget: parsed.data.budget,
      isEval: true,
    });

    const [token, consentToken] = await Promise.all([
      createBearerToken(userId, "eval", {
        ttlHours: 24,
        scopes: ["mcp:read", "mcp:write"],
      }),
      createBearerToken(userId, "eval-consent", {
        ttlHours: 24,
        scopes: ["mcp:consent"],
      }),
    ]);

    return NextResponse.json({
      token,
      consent_token: consentToken,
      user_id: userId,
      profile: {
        diet,
        allergens,
        city: cityInfo.city,
        budget: parsed.data.budget,
      },
    });
  } catch (error) {
    console.error("Eval token error:", error);
    return NextResponse.json(
      { error: "Failed to provision eval user and token." },
      { status: 500 }
    );
  }
}

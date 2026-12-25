import crypto from "crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { createBearerToken } from "@/lib/auth";
import { normalizeCity } from "@/lib/geo";
import { normalizeAllergen, normalizeDiet } from "@/lib/guardrails";

const evalTokenSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).default("veg"),
  allergens: z.array(z.string()).default([]),
  city: z.string().default("Bengaluru"),
  budget: z.number().int().positive().max(100000).default(500),
  address: z.string().optional(),
  name: z.string().optional(),
});

export async function POST(req: Request) {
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
    const userId = `eval_${crypto.randomUUID()}`;
    const diet = normalizeDiet(parsed.data.diet);
    const allergens = [
      ...new Set(parsed.data.allergens.map(normalizeAllergen)),
    ];

    await db.insert(users).values({
      id: userId,
      email: null,
      passwordHash: null,
      name: parsed.data.name?.trim() || `Eval User (${cityInfo.city})`,
      address: parsed.data.address?.trim() || cityInfo.defaultAddress,
      city: cityInfo.city,
      lat: cityInfo.lat,
      lng: cityInfo.lng,
      diet,
      allergens,
      budget: parsed.data.budget,
      isEval: true,
    });

    const token = await createBearerToken(userId, "eval");

    return NextResponse.json({
      token,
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

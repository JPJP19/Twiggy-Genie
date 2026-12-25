import crypto from "crypto";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import {
  createBearerToken,
  hashPassword,
  setSessionCookie,
  toSafeUser,
  validatePasswordStrength,
} from "@/lib/auth";
import { geocodeAddress, normalizeCity } from "@/lib/geo";
import { normalizeAllergenList, normalizeDiet } from "@/lib/guardrails";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1).max(80),
  city: z.string().optional(),
  address: z.string().optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().int().positive().max(100000).optional(),
});

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = checkRateLimit(`signup:${ip}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many signup attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const body = await req.json();
    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid signup payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const strengthError = validatePasswordStrength(parsed.data.password);
    if (strengthError) {
      return NextResponse.json({ error: strengthError }, { status: 400 });
    }

    const db = getDb();
    const email = parsed.data.email.trim().toLowerCase();
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (existing) {
      return NextResponse.json(
        { error: "An account with this email already exists." },
        { status: 409 }
      );
    }

    const cityInfo = normalizeCity(parsed.data.city);
    const address = parsed.data.address?.trim() || cityInfo.defaultAddress;
    const coords = geocodeAddress(cityInfo.city, address);
    const userId = `usr_${crypto.randomUUID()}`;
    const diet = normalizeDiet(parsed.data.diet);
    const allergens = normalizeAllergenList(parsed.data.allergens ?? []);

    const [created] = await db
      .insert(users)
      .values({
        id: userId,
        email,
        passwordHash: hashPassword(parsed.data.password),
        name: parsed.data.name.trim(),
        city: cityInfo.city,
        address,
        lat: coords.lat,
        lng: coords.lng,
        diet,
        allergens,
        budget: parsed.data.budget ?? 500,
        isEval: false,
      })
      .returning();

    await setSessionCookie(userId);
    const mcpToken = await createBearerToken(userId, "web-signup");

    return NextResponse.json(
      { user: toSafeUser(created), mcp_token: mcpToken },
      { status: 201 }
    );
  } catch (error) {
    console.error("Signup error:", error);
    return NextResponse.json(
      { error: "Failed to create account." },
      { status: 500 }
    );
  }
}

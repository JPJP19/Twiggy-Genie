import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import {
  createBearerToken,
  resolveUserFromRequest,
  toSafeUser,
} from "@/lib/auth";
import { normalizeCity } from "@/lib/geo";
import { normalizeAllergen, normalizeDiet } from "@/lib/guardrails";

const patchProfileSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  address: z.string().min(3).max(250).optional(),
  city: z.string().optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().int().positive().max(100000).optional(),
});

export async function GET(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ user: null }, { status: 401 });
  }
  return NextResponse.json({ user });
}

export async function PATCH(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const parsed = patchProfileSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid profile payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const updates: Partial<typeof users.$inferInsert> = {};
    if (parsed.data.name) updates.name = parsed.data.name.trim();
    if (parsed.data.city) {
      const cityInfo = normalizeCity(parsed.data.city);
      updates.city = cityInfo.city;
      updates.lat = cityInfo.lat;
      updates.lng = cityInfo.lng;
      if (!parsed.data.address) {
        updates.address = cityInfo.defaultAddress;
      }
    }
    if (parsed.data.address) updates.address = parsed.data.address.trim();
    if (parsed.data.diet) updates.diet = normalizeDiet(parsed.data.diet);
    if (parsed.data.allergens) {
      updates.allergens = [
        ...new Set(parsed.data.allergens.map(normalizeAllergen)),
      ];
    }
    if (typeof parsed.data.budget === "number") {
      updates.budget = parsed.data.budget;
    }

    const db = getDb();
    const [updated] = await db
      .update(users)
      .set(updates)
      .where(eq(users.id, user.id))
      .returning();

    return NextResponse.json({ user: toSafeUser(updated) });
  } catch (error) {
    console.error("Profile update error:", error);
    return NextResponse.json(
      { error: "Failed to update profile." },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const token = await createBearerToken(user.id, "manual-mcp-token");
  return NextResponse.json({ token });
}

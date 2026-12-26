import crypto from "crypto";
import { NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { userAddresses, users } from "@/db/schema";
import {
  createBearerToken,
  resolveUserFromRequest,
  revokeBearerToken,
  toSafeUser,
} from "@/lib/auth";
import { normalizeAndValidatePhone } from "@/lib/email-otp";
import { geocodeAddress, normalizeCity } from "@/lib/geo";
import { normalizeAllergenList, normalizeDiet } from "@/lib/guardrails";

const patchProfileSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  phone: z.string().trim().min(8).max(24).optional(),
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
  return NextResponse.json(
    { user },
    { headers: { "Cache-Control": "private, no-store" } }
  );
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
    const targetCity = parsed.data.city
      ? normalizeCity(parsed.data.city).city
      : user.city;
    const targetAddress = parsed.data.address
      ? parsed.data.address.trim()
      : parsed.data.city
        ? normalizeCity(parsed.data.city).defaultAddress
        : user.address;

    if (parsed.data.name) updates.name = parsed.data.name.trim();
    const db = getDb();

    if (typeof parsed.data.phone === "string") {
      const normalizedPhone = normalizeAndValidatePhone(parsed.data.phone);
      if (!normalizedPhone) {
        return NextResponse.json(
          {
            error:
              "Please enter a valid 10-digit Indian mobile number or international number with country code.",
          },
          { status: 400 }
        );
      }
      if (normalizedPhone !== user.phone) {
        const [taken] = await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.phone, normalizedPhone), ne(users.id, user.id)))
          .limit(1);
        if (taken) {
          return NextResponse.json(
            { error: "This mobile number is already registered to another account." },
            { status: 409 }
          );
        }
        updates.phone = normalizedPhone;
        updates.phoneVerified = false;
      }
    }
    if (parsed.data.city || parsed.data.address) {
      const coords = geocodeAddress(targetCity, targetAddress);
      updates.city = targetCity;
      updates.address = targetAddress;
      updates.lat = coords.lat;
      updates.lng = coords.lng;
    }
    if (parsed.data.diet) updates.diet = normalizeDiet(parsed.data.diet);
    if (parsed.data.allergens) {
      updates.allergens = normalizeAllergenList(parsed.data.allergens);
    }
    if (typeof parsed.data.budget === "number") {
      updates.budget = parsed.data.budget;
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(users)
        .set(updates)
        .where(eq(users.id, user.id))
        .returning();

      if (parsed.data.city || parsed.data.address) {
        const [existingDefault] = await tx
          .select()
          .from(userAddresses)
          .where(
            and(
              eq(userAddresses.userId, user.id),
              eq(userAddresses.isDefault, true)
            )
          )
          .limit(1);

        if (existingDefault) {
          await tx
            .update(userAddresses)
            .set({
              city: row.city,
              address: row.address,
              lat: row.lat,
              lng: row.lng,
            })
            .where(eq(userAddresses.id, existingDefault.id));
        } else {
          await tx.insert(userAddresses).values({
            id: `addr_${crypto.randomUUID()}`,
            userId: user.id,
            label: "Home",
            city: row.city,
            address: row.address,
            lat: row.lat,
            lng: row.lng,
            isDefault: true,
          });
        }
      }

      return row;
    });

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

export async function DELETE(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as { token?: string };
  if (!body.token) {
    return NextResponse.json({ error: "token is required" }, { status: 400 });
  }
  const revoked = await revokeBearerToken(body.token);
  return NextResponse.json({ revoked });
}

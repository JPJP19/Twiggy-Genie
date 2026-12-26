import crypto from "crypto";
import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { cartItems, userAddresses, users } from "@/db/schema";
import { resolveUserFromRequest, toSafeUser } from "@/lib/auth";
import { geocodeAddress, normalizeCity } from "@/lib/geo";
import { checkRateLimit } from "@/lib/rate-limit";

const createAddressSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, "Enter an address label (e.g. Home, Work).")
    .max(30),
  city: z.string().min(2),
  address: z
    .string()
    .trim()
    .min(5, "Enter a delivery address (at least 5 characters).")
    .max(250),
  make_active: z.boolean().optional(),
});

async function ensureSeededAddresses(
  userId: string,
  user: { city: string; address: string; lat: number; lng: number }
) {
  const db = getDb();
  let rows = await db
    .select()
    .from(userAddresses)
    .where(eq(userAddresses.userId, userId))
    .orderBy(asc(userAddresses.createdAt));

  if (rows.length === 0) {
    const [inserted] = await db
      .insert(userAddresses)
      .values({
        id: `addr_${crypto.randomUUID()}`,
        userId,
        label: "Home",
        city: user.city,
        address: user.address,
        lat: user.lat,
        lng: user.lng,
        isDefault: true,
      })
      .returning();
    if (inserted) {
      rows = [inserted];
    }
  }
  return rows;
}

export async function GET(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const rows = await ensureSeededAddresses(user.id, user);
    return NextResponse.json(
      {
        addresses: rows.map((r) => ({
          id: r.id,
          label: r.label,
          city: r.city,
          address: r.address,
          is_default: r.isDefault,
        })),
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("Addresses GET error:", error);
    return NextResponse.json(
      { error: "Failed to load saved addresses." },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const rl = await checkRateLimit(`addr_create:${user.id}`, 30, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many address updates. Please wait briefly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const body = await req.json();
    const parsed = createAddressSchema.safeParse(body);
    if (!parsed.success) {
      const fields = parsed.error.flatten().fieldErrors;
      return NextResponse.json(
        {
          error:
            fields.address?.[0] ||
            fields.label?.[0] ||
            "Invalid address details.",
        },
        { status: 400 }
      );
    }

    const db = getDb();
    const existing = await ensureSeededAddresses(user.id, user);
    if (existing.length >= 12) {
      return NextResponse.json(
        { error: "You can save up to 12 delivery addresses per account." },
        { status: 400 }
      );
    }

    const cityInfo = normalizeCity(parsed.data.city);
    const trimmedAddress = parsed.data.address.trim();
    const coords = geocodeAddress(cityInfo.city, trimmedAddress);
    const makeActive = parsed.data.make_active ?? true;

    const result = await db.transaction(async (tx) => {
      if (makeActive) {
        await tx
          .update(userAddresses)
          .set({ isDefault: false })
          .where(eq(userAddresses.userId, user.id));
      }

      const [created] = await tx
        .insert(userAddresses)
        .values({
          id: `addr_${crypto.randomUUID()}`,
          userId: user.id,
          label: parsed.data.label.trim(),
          city: cityInfo.city,
          address: trimmedAddress,
          lat: coords.lat,
          lng: coords.lng,
          isDefault: makeActive,
        })
        .returning();

      let updatedUser = null;
      let cartCleared = false;

      if (makeActive) {
        if (cityInfo.city !== user.city) {
          const deletedCart = await tx
            .delete(cartItems)
            .where(eq(cartItems.userId, user.id))
            .returning({ id: cartItems.id });
          cartCleared = deletedCart.length > 0;
        }
        const [u] = await tx
          .update(users)
          .set({
            city: cityInfo.city,
            address: trimmedAddress,
            lat: coords.lat,
            lng: coords.lng,
          })
          .where(eq(users.id, user.id))
          .returning();
        updatedUser = u ?? null;
      }

      const all = await tx
        .select()
        .from(userAddresses)
        .where(eq(userAddresses.userId, user.id))
        .orderBy(asc(userAddresses.createdAt));

      return { created, updatedUser, cartCleared, all };
    });

    return NextResponse.json(
      {
        address: {
          id: result.created.id,
          label: result.created.label,
          city: result.created.city,
          address: result.created.address,
          is_default: result.created.isDefault,
        },
        ...(result.updatedUser ? { user: toSafeUser(result.updatedUser) } : {}),
        cart_cleared: result.cartCleared,
        addresses: result.all.map((r) => ({
          id: r.id,
          label: r.label,
          city: r.city,
          address: r.address,
          is_default: r.isDefault,
        })),
      },
      { status: 201, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    console.error("Addresses POST error:", error);
    return NextResponse.json(
      { error: "Failed to save address." },
      { status: 500 }
    );
  }
}

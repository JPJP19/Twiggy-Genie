import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { cartItems, userAddresses, users } from "@/db/schema";
import { resolveUserFromRequest, toSafeUser } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const rl = await checkRateLimit(`addr_switch:${user.id}`, 40, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many address switches. Please wait briefly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const { id } = await context.params;
    const db = getDb();

    const result = await db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(userAddresses)
        .where(and(eq(userAddresses.id, id), eq(userAddresses.userId, user.id)))
        .limit(1);

      if (!target) {
        return { error: "Saved address not found.", status: 404 as const };
      }

      await tx
        .update(userAddresses)
        .set({ isDefault: false })
        .where(eq(userAddresses.userId, user.id));

      await tx
        .update(userAddresses)
        .set({ isDefault: true })
        .where(eq(userAddresses.id, target.id));

      let cartCleared = false;
      if (target.city !== user.city) {
        const deleted = await tx
          .delete(cartItems)
          .where(eq(cartItems.userId, user.id))
          .returning({ id: cartItems.id });
        cartCleared = deleted.length > 0;
      }

      const [updatedUser] = await tx
        .update(users)
        .set({
          city: target.city,
          address: target.address,
          lat: target.lat,
          lng: target.lng,
        })
        .where(eq(users.id, user.id))
        .returning();

      const all = await tx
        .select()
        .from(userAddresses)
        .where(eq(userAddresses.userId, user.id))
        .orderBy(asc(userAddresses.createdAt));

      return { updatedUser, cartCleared, all };
    });

    if ("error" in result) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status }
      );
    }

    return NextResponse.json(
      {
        user: toSafeUser(result.updatedUser),
        cart_cleared: result.cartCleared,
        addresses: result.all.map((r) => ({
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
    console.error("Address activate error:", error);
    return NextResponse.json(
      { error: "Failed to switch delivery address." },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { id } = await context.params;
    const db = getDb();

    const result = await db.transaction(async (tx) => {
      const all = await tx
        .select()
        .from(userAddresses)
        .where(eq(userAddresses.userId, user.id))
        .orderBy(asc(userAddresses.createdAt));

      const target = all.find((a) => a.id === id);
      if (!target) {
        return { error: "Saved address not found.", status: 404 as const };
      }
      if (all.length <= 1 || target.isDefault) {
        return {
          error: "Switch to another address before removing your active address.",
          status: 409 as const,
        };
      }

      await tx
        .delete(userAddresses)
        .where(and(eq(userAddresses.id, id), eq(userAddresses.userId, user.id)));

      const remaining = all.filter((a) => a.id !== id);
      return { remaining };
    });

    if ("error" in result) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status }
      );
    }

    return NextResponse.json(
      {
        addresses: result.remaining.map((r) => ({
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
    console.error("Address delete error:", error);
    return NextResponse.json(
      { error: "Failed to remove saved address." },
      { status: 500 }
    );
  }
}

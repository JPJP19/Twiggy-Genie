import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { groupOrderItems, groupOrders } from "@/db/schema";
import { resolveUserFromRequest } from "@/lib/auth";
import { addToCart, clearCart, CommerceError, viewCart } from "@/lib/commerce";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const db = getDb();

  const [group] = await db
    .select()
    .from(groupOrders)
    .where(and(eq(groupOrders.id, id), eq(groupOrders.hostUserId, user.id)))
    .limit(1);

  if (!group) {
    return NextResponse.json(
      { error: "Group order not found for this host." },
      { status: 404 }
    );
  }

  const items = await db
    .select()
    .from(groupOrderItems)
    .where(eq(groupOrderItems.groupOrderId, group.id));

  if (items.length === 0) {
    return NextResponse.json(
      { error: "No items added to this group order yet." },
      { status: 400 }
    );
  }

  await clearCart(user);

  const skipped: { dish_id: string; reason: string }[] = [];
  for (const item of items) {
    try {
      await addToCart(user, { dish_id: item.dishId, quantity: item.quantity });
    } catch (err) {
      if (err instanceof CommerceError) {
        skipped.push({ dish_id: item.dishId, reason: err.message });
      }
    }
  }

  await db
    .update(groupOrders)
    .set({ status: "IMPORTED" })
    .where(eq(groupOrders.id, group.id));

  const cart = await viewCart(user);
  return NextResponse.json({ cart, skipped });
}

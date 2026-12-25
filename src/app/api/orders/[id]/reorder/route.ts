import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { orderItems, orders } from "@/db/schema";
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

  const [order] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, id), eq(orders.userId, user.id)))
    .limit(1);

  if (!order) {
    return NextResponse.json({ error: "Order not found." }, { status: 404 });
  }

  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, order.id));

  if (items.length === 0) {
    return NextResponse.json(
      { error: "No items found in this order." },
      { status: 400 }
    );
  }

  await clearCart(user);

  const skipped: { dish_name: string; reason: string }[] = [];
  for (const item of items) {
    try {
      await addToCart(user, { dish_id: item.dishId, quantity: item.quantity });
    } catch (err) {
      if (err instanceof CommerceError) {
        skipped.push({ dish_name: item.dishName, reason: err.message });
      }
    }
  }

  const cart = await viewCart(user);
  return NextResponse.json({ cart, skipped });
}

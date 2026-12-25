import crypto from "crypto";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { dishes, groupOrderItems, groupOrders, restaurants } from "@/db/schema";

const addGroupItemSchema = z.object({
  contributor_name: z.string().min(1).max(60),
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(20).default(1),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const db = getDb();

  const [group] = await db
    .select()
    .from(groupOrders)
    .where(eq(groupOrders.id, id))
    .limit(1);

  if (!group) {
    return NextResponse.json({ error: "Group order not found." }, { status: 404 });
  }
  if (group.status !== "OPEN") {
    return NextResponse.json(
      { error: "This group order is already closed." },
      { status: 400 }
    );
  }

  try {
    const body = await req.json();
    const parsed = addGroupItemSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const [dish] = await db
      .select()
      .from(dishes)
      .where(eq(dishes.id, parsed.data.dish_id))
      .limit(1);
    if (!dish) {
      return NextResponse.json({ error: "Dish not found." }, { status: 404 });
    }

    const [rest] = await db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, dish.restaurantId))
      .limit(1);
    if (!rest || !rest.isOpen) {
      return NextResponse.json(
        { error: "Selected restaurant is currently closed." },
        { status: 400 }
      );
    }

    if (group.restaurantId && group.restaurantId !== rest.id) {
      return NextResponse.json(
        {
          error:
            "All items in a group order must come from the same restaurant.",
        },
        { status: 400 }
      );
    }

    if (!group.restaurantId) {
      await db
        .update(groupOrders)
        .set({ restaurantId: rest.id })
        .where(eq(groupOrders.id, group.id));
    }

    await db.insert(groupOrderItems).values({
      id: crypto.randomUUID(),
      groupOrderId: group.id,
      contributorName: parsed.data.contributor_name.trim(),
      dishId: dish.id,
      quantity: parsed.data.quantity,
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Add group item error:", error);
    return NextResponse.json(
      { error: "Failed to add group item." },
      { status: 500 }
    );
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const db = getDb();
  const body = (await req.json().catch(() => ({}))) as {
    restaurant_id?: string;
  };
  if (!body.restaurant_id) {
    return NextResponse.json(
      { error: "restaurant_id is required." },
      { status: 400 }
    );
  }

  const [rest] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, body.restaurant_id))
    .limit(1);
  if (!rest || !rest.isOpen) {
    return NextResponse.json(
      { error: "Restaurant is closed or not found." },
      { status: 400 }
    );
  }

  await db
    .update(groupOrders)
    .set({ restaurantId: rest.id })
    .where(eq(groupOrders.id, id));
  return NextResponse.json({ ok: true });
}

import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { dishes, groupOrderItems, groupOrders, restaurants } from "@/db/schema";
import { sanitizeRestaurantText } from "@/lib/guardrails";

export async function GET(
  _req: Request,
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

  const items = await db
    .select({
      id: groupOrderItems.id,
      contributor_name: groupOrderItems.contributorName,
      dish_id: dishes.id,
      dish_name: dishes.name,
      unit_price: dishes.price,
      veg_type: dishes.vegType,
      quantity: groupOrderItems.quantity,
    })
    .from(groupOrderItems)
    .innerJoin(dishes, eq(groupOrderItems.dishId, dishes.id))
    .where(eq(groupOrderItems.groupOrderId, group.id));

  const cityRestaurants = await db
    .select()
    .from(restaurants)
    .where(and(eq(restaurants.city, group.city), eq(restaurants.isOpen, true)));

  const selectedRestaurant = group.restaurantId
    ? cityRestaurants.find((r) => r.id === group.restaurantId) ?? null
    : null;

  const menu = selectedRestaurant
    ? await db
        .select()
        .from(dishes)
        .where(eq(dishes.restaurantId, selectedRestaurant.id))
    : [];

  const totalAmount = items.reduce(
    (sum, i) => sum + i.unit_price * i.quantity,
    0
  );

  return NextResponse.json({
    group_order: group,
    selected_restaurant: selectedRestaurant
      ? {
          id: selectedRestaurant.id,
          name: selectedRestaurant.name,
          cuisine: selectedRestaurant.cuisine,
          rating: selectedRestaurant.rating,
          description: sanitizeRestaurantText(selectedRestaurant.description)
            .cleanText,
        }
      : null,
    open_restaurants: cityRestaurants.slice(0, 20).map((r) => ({
      id: r.id,
      name: r.name,
      cuisine: r.cuisine,
      rating: r.rating,
    })),
    menu: menu.map((d) => ({
      id: d.id,
      name: d.name,
      veg_type: d.vegType,
      jain_friendly: d.jainFriendly,
      spice_level: d.spiceLevel,
      allergens: d.allergens,
      price: d.price,
      rating: d.rating,
    })),
    items,
    total_amount: totalAmount,
  });
}

import crypto from "crypto";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  cartItems,
  dishes,
  groupOrderItems,
  groupOrders,
  restaurants,
} from "@/db/schema";
import { resolveUserFromRequest } from "@/lib/auth";
import {
  allocateFeeShares,
  calculateOrderFees,
  CommerceError,
  isRestaurantOpenForOrdering,
  viewCart,
} from "@/lib/commerce";
import { findAllergenConflicts, isDietCompatible } from "@/lib/guardrails";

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

  try {
    const splits = await db.transaction(async (tx) => {
      // Idempotent lock: atomically transition OPEN -> IMPORTED inside transaction.
      const claimed = await tx
        .update(groupOrders)
        .set({ status: "IMPORTED" })
        .where(
          and(
            eq(groupOrders.id, id),
            eq(groupOrders.hostUserId, user.id),
            eq(groupOrders.status, "OPEN")
          )
        )
        .returning();

      const group = claimed[0];
      if (!group) {
        const [existing] = await tx
          .select()
          .from(groupOrders)
          .where(and(eq(groupOrders.id, id), eq(groupOrders.hostUserId, user.id)))
          .limit(1);
        if (!existing) {
          throw new CommerceError(
            "GROUP_NOT_FOUND",
            "Group order not found for this host.",
            404
          );
        }
        throw new CommerceError(
          "GROUP_ALREADY_IMPORTED",
          "This group order has already been imported into a cart.",
          409
        );
      }

      if (group.expiresAt && group.expiresAt.getTime() <= Date.now()) {
        throw new CommerceError(
          "GROUP_EXPIRED",
          "This group order has expired.",
          410
        );
      }

      const items = await tx
        .select({
          item: groupOrderItems,
          dish: dishes,
          restaurant: restaurants,
        })
        .from(groupOrderItems)
        .innerJoin(dishes, eq(groupOrderItems.dishId, dishes.id))
        .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
        .where(eq(groupOrderItems.groupOrderId, group.id));

      if (items.length === 0) {
        throw new CommerceError(
          "EMPTY_GROUP",
          "No items added to this group order yet.",
          400
        );
      }

      // Validate EVERY participant's own dietary & allergen rules + restaurant open status.
      const mergedByDish = new Map<
        string,
        { restaurantId: string; quantity: number }
      >();
      const participantTotals = new Map<string, number>();
      const participantSpendByKey = new Map<string, number>();
      const participantBudgets = new Map<string, number>();

      for (const { item, dish, restaurant } of items) {
        if (!isRestaurantOpenForOrdering(restaurant)) {
          throw new CommerceError(
            "RESTAURANT_CLOSED",
            `${restaurant.name} is closed and cannot fulfill this group order.`,
            400
          );
        }
        if (!isDietCompatible(item.participantDiet, dish)) {
          throw new CommerceError(
            "PARTICIPANT_DIET_VIOLATION",
            `Item "${dish.name}" violates ${item.contributorName}'s ${item.participantDiet} diet.`,
            400
          );
        }
        if (!isDietCompatible(user.diet, dish)) {
          throw new CommerceError(
            "HOST_DIET_VIOLATION",
            `Item "${dish.name}" added by ${item.contributorName} violates the host's ${user.diet} diet.`,
            400
          );
        }
        const hostConflicts = findAllergenConflicts(
          user.allergens,
          dish.allergens,
          dish.mayContainAllergens,
          dish.sharedEquipment,
          dish.name,
          dish.ingredientList
        );
        if (hostConflicts.length > 0) {
          throw new CommerceError(
            "HOST_ALLERGEN_CONFLICT",
            `Item "${dish.name}" conflicts with host allergen(s): ${hostConflicts.join(", ")}.`,
            400
          );
        }
        const conflicts = findAllergenConflicts(
          item.participantAllergens ?? [],
          dish.allergens,
          dish.mayContainAllergens,
          dish.sharedEquipment,
          dish.name,
          dish.ingredientList
        );
        if (conflicts.length > 0) {
          throw new CommerceError(
            "PARTICIPANT_ALLERGEN_CONFLICT",
            `Item "${dish.name}" conflicts with ${item.contributorName}'s allergen(s): ${conflicts.join(", ")}.`,
            400
          );
        }

        const prev = mergedByDish.get(dish.id);
        mergedByDish.set(dish.id, {
          restaurantId: restaurant.id,
          quantity: (prev?.quantity ?? 0) + item.quantity,
        });

        participantTotals.set(
          item.contributorName,
          (participantTotals.get(item.contributorName) ?? 0) +
            dish.price * item.quantity
        );

        const pKey =
          item.participantId ||
          item.contributorName.trim().toLowerCase().replace(/\s+/g, " ");
        const nextSpend =
          (participantSpendByKey.get(pKey) ?? 0) + dish.price * item.quantity;
        participantSpendByKey.set(pKey, nextSpend);

        if (typeof item.participantBudget === "number" && item.participantBudget > 0) {
          const prevCap = participantBudgets.get(pKey);
          const cap = prevCap ? Math.min(prevCap, item.participantBudget) : item.participantBudget;
          participantBudgets.set(pKey, cap);
          if (nextSpend > cap) {
            throw new CommerceError(
              "PARTICIPANT_BUDGET_EXCEEDED",
              `${item.contributorName}'s group items (₹${nextSpend}) exceed their ₹${cap} budget.`,
              400
            );
          }
        }
      }

      await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
      for (const [dishId, entry] of mergedByDish.entries()) {
        await tx.insert(cartItems).values({
          id: crypto.randomUUID(),
          userId: user.id,
          restaurantId: entry.restaurantId,
          dishId,
          quantity: entry.quantity,
        });
      }

      const totalSub = [...participantTotals.values()].reduce((a, b) => a + b, 0);
      const fees = calculateOrderFees(totalSub);

      return allocateFeeShares(
        [...participantTotals.entries()].map(([key, subtotal]) => ({
          key,
          subtotal,
        })),
        fees.total_amount
      ).map((entry) => ({
        contributor_name: entry.key,
        subtotal_amount: entry.subtotal_amount,
        payable_share: entry.payable_share,
      }));
    });

    const cart = await viewCart(user);
    return NextResponse.json({ cart, participant_splits: splits });
  } catch (err) {
    if (err instanceof CommerceError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.status }
      );
    }
    console.error("Group checkout error:", err);
    return NextResponse.json(
      { error: "Failed to import group order." },
      { status: 500 }
    );
  }
}

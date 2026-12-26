import crypto from "crypto";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import {
  dishes,
  groupOrderItems,
  groupOrders,
  restaurants,
} from "@/db/schema";
import { resolveUserFromRequest, safeTokenEqual } from "@/lib/auth";
import { isRestaurantOpenForOrdering } from "@/lib/commerce";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  findAllergenConflicts,
  isDietCompatible,
  normalizeAllergenList,
  normalizeDiet,
} from "@/lib/guardrails";

const addGroupItemSchema = z.object({
  token: z.string().min(1),
  participant_id: z.string().min(1).max(100).optional(),
  contributor_name: z.string().min(1).max(60),
  participant_diet: z
    .enum(["veg", "jain", "eggetarian", "nonveg"])
    .default("veg"),
  participant_allergens: z.array(z.string()).default([]),
  participant_budget: z.number().int().positive().max(50000).optional(),
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(20).default(1),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`group_item:${ip}`, 40, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many group item updates. Please wait briefly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }
  const { id } = await context.params;
  const db = getDb();

  const [group] = await db
    .select()
    .from(groupOrders)
    .where(eq(groupOrders.id, id))
    .limit(1);

  if (!group) {
    return NextResponse.json(
      { error: "Group order not found." },
      { status: 404 }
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

    if (!safeTokenEqual(parsed.data.token, group.inviteToken)) {
      return NextResponse.json(
        { error: "Invalid group invitation token." },
        { status: 403 }
      );
    }
    if (group.status !== "OPEN") {
      return NextResponse.json(
        { error: "This group order is already locked or imported." },
        { status: 400 }
      );
    }
    if (group.expiresAt && group.expiresAt.getTime() <= Date.now()) {
      return NextResponse.json(
        { error: "This group order has expired." },
        { status: 410 }
      );
    }
    if (group.deadlineAt && group.deadlineAt.getTime() <= Date.now()) {
      return NextResponse.json(
        { error: "The group order deadline has passed." },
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
    if (!rest || !isRestaurantOpenForOrdering(rest)) {
      return NextResponse.json(
        { error: "Selected restaurant is currently closed." },
        { status: 400 }
      );
    }

    const pDiet = normalizeDiet(parsed.data.participant_diet);
    const pAllergens = normalizeAllergenList(parsed.data.participant_allergens);

    if (!isDietCompatible(pDiet, dish)) {
      return NextResponse.json(
        {
          error: `"${dish.name}" violates ${parsed.data.contributor_name}'s ${pDiet} diet.`,
        },
        { status: 400 }
      );
    }

    const conflicts = findAllergenConflicts(
      pAllergens,
      dish.allergens,
      dish.mayContainAllergens,
      dish.sharedEquipment,
      dish.name,
      dish.ingredientList
    );
    if (conflicts.length > 0) {
      return NextResponse.json(
        {
          error: `"${dish.name}" conflicts with ${parsed.data.contributor_name}'s allergen(s): ${conflicts.join(", ")}.`,
        },
        { status: 400 }
      );
    }

    await db.transaction(async (tx) => {
      // Acquire row-level lock on group_orders to serialize item insertion & checkout.
      const [locked] = await tx
        .select()
        .from(groupOrders)
        .where(and(eq(groupOrders.id, group.id), eq(groupOrders.status, "OPEN")))
        .for("update")
        .limit(1);
      if (!locked) {
        throw new Error("GROUP_CLOSED");
      }
      if (locked.restaurantId && locked.restaurantId !== rest.id) {
        throw new Error("DIFFERENT_RESTAURANT");
      }

      const contributorKey =
        parsed.data.participant_id?.trim() ||
        parsed.data.contributor_name.trim().toLowerCase();
      const existingParticipantItems = await tx
        .select({
          participantId: groupOrderItems.participantId,
          contributorName: groupOrderItems.contributorName,
          participantBudget: groupOrderItems.participantBudget,
          unitPrice: dishes.price,
          quantity: groupOrderItems.quantity,
        })
        .from(groupOrderItems)
        .innerJoin(dishes, eq(groupOrderItems.dishId, dishes.id))
        .where(eq(groupOrderItems.groupOrderId, group.id));

      if (existingParticipantItems.length >= 50) {
        throw new Error("GROUP_ITEM_LIMIT");
      }

      const sameParticipant = existingParticipantItems.filter((row) =>
        parsed.data.participant_id && row.participantId
          ? row.participantId === parsed.data.participant_id.trim()
          : row.contributorName.trim().toLowerCase() ===
            parsed.data.contributor_name.trim().toLowerCase()
      );
      const statedBudgets = sameParticipant
        .map((r) => r.participantBudget)
        .filter((b): b is number => typeof b === "number" && b > 0);
      if (parsed.data.participant_budget) {
        statedBudgets.push(parsed.data.participant_budget);
      }
      if (statedBudgets.length > 0) {
        const cap = Math.min(...statedBudgets);
        const currentSpend = sameParticipant.reduce(
          (sum, r) => sum + r.unitPrice * r.quantity,
          0
        );
        const projectedSpend = currentSpend + dish.price * parsed.data.quantity;
        if (projectedSpend > cap) {
          throw new Error(`PARTICIPANT_BUDGET_EXCEEDED:${cap}:${projectedSpend}`);
        }
      }

      if (!locked.restaurantId) {
        await tx
          .update(groupOrders)
          .set({ restaurantId: rest.id })
          .where(eq(groupOrders.id, group.id));
      }

      await tx.insert(groupOrderItems).values({
        id: crypto.randomUUID(),
        groupOrderId: group.id,
        participantId: parsed.data.participant_id?.trim() || contributorKey,
        contributorName: parsed.data.contributor_name.trim(),
        participantDiet: pDiet,
        participantAllergens: pAllergens,
        participantBudget: parsed.data.participant_budget ?? null,
        dishId: dish.id,
        quantity: parsed.data.quantity,
      });
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "GROUP_CLOSED") {
        return NextResponse.json(
          { error: "This group order is no longer open." },
          { status: 400 }
        );
      }
      if (error.message === "GROUP_ITEM_LIMIT") {
        return NextResponse.json(
          { error: "Group order has reached the maximum of 50 item entries." },
          { status: 400 }
        );
      }
      if (error.message === "DIFFERENT_RESTAURANT") {
        return NextResponse.json(
          {
            error:
              "All items in a group order must come from the same restaurant.",
          },
          { status: 400 }
        );
      }
      if (error.message.startsWith("PARTICIPANT_BUDGET_EXCEEDED:")) {
        const [, cap, projected] = error.message.split(":");
        return NextResponse.json(
          {
            error: `Adding this item brings the participant's total to ₹${projected}, exceeding their ₹${cap} budget.`,
          },
          { status: 400 }
        );
      }
    }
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
      { error: "Only the authenticated group host can configure this group." },
      { status: 403 }
    );
  }
  if (group.status !== "OPEN") {
    return NextResponse.json(
      { error: "Group order is already closed." },
      { status: 400 }
    );
  }

  const body = (await req.json().catch(() => ({}))) as {
    restaurant_id?: string | null;
    clear_items?: boolean;
    deadline_minutes?: number;
  };

  const updates: Partial<typeof groupOrders.$inferInsert> = {};
  let shouldClearItems = false;

  if (body.restaurant_id === null) {
    const existingItems = await db
      .select({ id: groupOrderItems.id })
      .from(groupOrderItems)
      .where(eq(groupOrderItems.groupOrderId, group.id));

    if (existingItems.length > 0 && !body.clear_items) {
      return NextResponse.json(
        {
          error:
            "Group bag currently has items from this restaurant. Confirm switching to clear existing items.",
          requires_clear_confirmation: true,
        },
        { status: 409 }
      );
    }
    updates.restaurantId = null;
    shouldClearItems = existingItems.length > 0 && Boolean(body.clear_items);
  } else if (typeof body.restaurant_id === "string" && body.restaurant_id.trim()) {
    const [rest] = await db
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, body.restaurant_id))
      .limit(1);
    if (!rest || !isRestaurantOpenForOrdering(rest)) {
      return NextResponse.json(
        { error: "Restaurant is closed or not found." },
        { status: 400 }
      );
    }
    if (group.restaurantId && group.restaurantId !== rest.id) {
      const existingItems = await db
        .select({ id: groupOrderItems.id })
        .from(groupOrderItems)
        .where(eq(groupOrderItems.groupOrderId, group.id));
      if (existingItems.length > 0 && !body.clear_items) {
        return NextResponse.json(
          {
            error:
              "Group bag currently has items from another restaurant. Confirm switching to clear existing items.",
            requires_clear_confirmation: true,
          },
          { status: 409 }
        );
      }
      shouldClearItems = existingItems.length > 0 && Boolean(body.clear_items);
    }
    updates.restaurantId = rest.id;
  }

  if (
    typeof body.deadline_minutes === "number" &&
    body.deadline_minutes >= 5 &&
    body.deadline_minutes <= 240
  ) {
    updates.deadlineAt = new Date(
      Date.now() + body.deadline_minutes * 60 * 1000
    );
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: "No updates provided." }, { status: 400 });
  }

  await db.transaction(async (tx) => {
    if (shouldClearItems) {
      await tx
        .delete(groupOrderItems)
        .where(eq(groupOrderItems.groupOrderId, group.id));
    }
    await tx
      .update(groupOrders)
      .set(updates)
      .where(eq(groupOrders.id, group.id));
  });
  return NextResponse.json({ ok: true });
}

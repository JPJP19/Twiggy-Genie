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
import {
  resolveUserFromRequest,
  safeTokenEqual,
  signGroupParticipantToken,
  verifyGroupParticipantToken,
} from "@/lib/auth";
import { isRestaurantOpenForOrdering } from "@/lib/commerce";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  findAllergenConflicts,
  isDietCompatible,
  normalizeAllergenList,
  normalizeDiet,
} from "@/lib/guardrails";
import type { DietType } from "@/db/schema";

const DIET_RANK: Record<DietType, number> = {
  jain: 3,
  veg: 2,
  eggetarian: 1,
  nonveg: 0,
};

function strictestDiet(a: DietType, b: DietType): DietType {
  return DIET_RANK[a] >= DIET_RANK[b] ? a : b;
}

function normalizeNameKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function readParticipantCookieToken(req: Request, groupId: string): string | undefined {
  const cookieName = `twiggy_grp_${groupId}`;
  const cookieHeader = req.headers.get("cookie") || "";
  const match = cookieHeader
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${cookieName}=`));
  return match ? decodeURIComponent(match.slice(cookieName.length + 1)) : undefined;
}

const addGroupItemSchema = z.object({
  token: z.string().min(1),
  participant_token: z.string().min(1).max(200).optional(),
  contributor_name: z.string().min(1).max(60),
  participant_diet: z
    .enum(["veg", "jain", "eggetarian", "nonveg"])
    .default("veg"),
  participant_allergens: z.array(z.string()).default([]),
  participant_budget: z.number().int().positive().max(50000).optional(),
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(20).default(1),
  acknowledge_unverified_risk: z.boolean().optional(),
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

    const requester = await resolveUserFromRequest(req);
    const pDiet = normalizeDiet(parsed.data.participant_diet);
    const pAllergens = normalizeAllergenList(parsed.data.participant_allergens);

    const cookieName = `twiggy_grp_${group.id}`;
    const cookieToken = readParticipantCookieToken(req, group.id);
    const verifiedFromCookie = verifyGroupParticipantToken(cookieToken, group.id);
    const verifiedFromBody = verifyGroupParticipantToken(
      parsed.data.participant_token,
      group.id
    );
    const verifiedGuestId = verifiedFromCookie || verifiedFromBody;
    const authenticatedAccountId = requester ? `usr:${requester.id}` : null;
    const verifiedParticipantId = authenticatedAccountId || verifiedGuestId;

    const issuedIdentity = await db.transaction(async (tx) => {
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

      const existingParticipantItems = await tx
        .select({
          participantId: groupOrderItems.participantId,
          contributorName: groupOrderItems.contributorName,
          participantDiet: groupOrderItems.participantDiet,
          participantAllergens: groupOrderItems.participantAllergens,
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

      const nameKey = normalizeNameKey(parsed.data.contributor_name);
      const nameMatches = existingParticipantItems.filter(
        (row) => normalizeNameKey(row.contributorName) === nameKey
      );

      if (
        !verifiedParticipantId &&
        nameMatches.some((row) => Boolean(row.participantId))
      ) {
        throw new Error("NAME_TAKEN_BY_ANOTHER_PARTICIPANT");
      }

      const priorForId = verifiedParticipantId
        ? existingParticipantItems.filter(
            (row) => row.participantId === verifiedParticipantId
          )
        : [];

      if (
        verifiedParticipantId &&
        nameMatches.some(
          (row) =>
            Boolean(row.participantId) &&
            row.participantId !== verifiedParticipantId
        )
      ) {
        throw new Error("NAME_TAKEN_BY_ANOTHER_PARTICIPANT");
      }

      if (
        priorForId.length > 0 &&
        normalizeNameKey(priorForId[0].contributorName) !== nameKey
      ) {
        throw new Error(
          `PARTICIPANT_IDENTITY_LOCKED:${priorForId[0].contributorName}`
        );
      }

      const effectiveParticipantId =
        verifiedParticipantId ||
        `gp_${crypto.randomBytes(12).toString("hex")}`;

      let effectiveDiet: DietType = requester
        ? strictestDiet(normalizeDiet(requester.diet), pDiet)
        : pDiet;
      const mergedAllergens = [...pAllergens, ...(requester?.allergens ?? [])];
      for (const prior of priorForId) {
        effectiveDiet = strictestDiet(
          effectiveDiet,
          normalizeDiet(prior.participantDiet)
        );
        mergedAllergens.push(...(prior.participantAllergens ?? []));
      }
      const effectiveAllergens = normalizeAllergenList(mergedAllergens);

      if (!isDietCompatible(effectiveDiet, dish)) {
        throw new Error(`PARTICIPANT_DIET_VIOLATION:${effectiveDiet}`);
      }

      const conflicts = findAllergenConflicts(
        effectiveAllergens,
        dish.allergens,
        dish.mayContainAllergens,
        dish.sharedEquipment,
        dish.name,
        dish.ingredientList
      );
      if (conflicts.length > 0) {
        throw new Error(`PARTICIPANT_ALLERGEN_CONFLICT:${conflicts.join(", ")}`);
      }

      if (
        effectiveAllergens.length > 0 &&
        !dish.allergenVerifiedBy &&
        parsed.data.acknowledge_unverified_risk !== true
      ) {
        throw new Error(
          `UNVERIFIED_CROSS_CONTACT_ACK_REQUIRED:${effectiveAllergens.join(", ")}`
        );
      }

      const sameParticipant = existingParticipantItems.filter(
        (row) =>
          row.participantId === effectiveParticipantId ||
          normalizeNameKey(row.contributorName) === nameKey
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

      const lockedBudget =
        statedBudgets.length > 0 ? Math.min(...statedBudgets) : null;
      const lockedContributorName =
        priorForId.length > 0
          ? priorForId[0].contributorName
          : parsed.data.contributor_name.trim();

      if (!locked.restaurantId) {
        await tx
          .update(groupOrders)
          .set({ restaurantId: rest.id })
          .where(eq(groupOrders.id, group.id));
      }

      await tx.insert(groupOrderItems).values({
        id: crypto.randomUUID(),
        groupOrderId: group.id,
        participantId: effectiveParticipantId,
        contributorName: lockedContributorName,
        participantDiet: effectiveDiet,
        participantAllergens: effectiveAllergens,
        participantBudget: lockedBudget,
        dishId: dish.id,
        quantity: parsed.data.quantity,
      });

      return effectiveParticipantId;
    });

    const participantToken = signGroupParticipantToken(group.id, issuedIdentity);
    const res = NextResponse.json({
      ok: true,
      participant_id: issuedIdentity,
      participant_token: participantToken,
    });
    res.cookies.set(cookieName, participantToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 4,
    });
    return res;
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "NAME_TAKEN_BY_ANOTHER_PARTICIPANT") {
        return NextResponse.json(
          {
            error:
              "That contributor name is already claimed by another participant session. Please enter a distinct name.",
          },
          { status: 403 }
        );
      }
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
      if (error.message.startsWith("PARTICIPANT_IDENTITY_LOCKED:")) {
        const lockedName = error.message.slice("PARTICIPANT_IDENTITY_LOCKED:".length);
        return NextResponse.json(
          {
            error: `Your session is already bound to "${lockedName}". Keep your name consistent within this group order.`,
          },
          { status: 403 }
        );
      }
      if (error.message.startsWith("PARTICIPANT_DIET_VIOLATION:")) {
        const d = error.message.slice("PARTICIPANT_DIET_VIOLATION:".length);
        return NextResponse.json(
          {
            error: `Selected dish violates your locked ${d} diet requirement.`,
          },
          { status: 400 }
        );
      }
      if (error.message.startsWith("PARTICIPANT_ALLERGEN_CONFLICT:")) {
        const c = error.message.slice("PARTICIPANT_ALLERGEN_CONFLICT:".length);
        return NextResponse.json(
          {
            error: `Selected dish conflicts with your allergen(s): ${c}.`,
          },
          { status: 400 }
        );
      }
      if (error.message.startsWith("UNVERIFIED_CROSS_CONTACT_ACK_REQUIRED:")) {
        const a = error.message.slice(
          "UNVERIFIED_CROSS_CONTACT_ACK_REQUIRED:".length
        );
        return NextResponse.json(
          {
            code: "UNVERIFIED_CROSS_CONTACT_ACK_REQUIRED",
            error: `This dish has unverified cross-contamination and ingredient records for your declared allergen(s) (${a}). Explicit acknowledgement is required before adding.`,
          },
          { status: 409 }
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

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const url = new URL(req.url);
  const body = (await req.json().catch(() => ({}))) as {
    item_id?: string;
    token?: string;
    participant_token?: string;
  };
  const itemId = url.searchParams.get("item_id")?.trim() || body.item_id?.trim() || "";
  const inviteToken = url.searchParams.get("token")?.trim() || body.token?.trim() || "";
  const participantToken =
    url.searchParams.get("participant_token")?.trim() ||
    body.participant_token?.trim() ||
    readParticipantCookieToken(req, id);

  if (!itemId) {
    return NextResponse.json({ error: "item_id is required." }, { status: 400 });
  }

  const requester = await resolveUserFromRequest(req);
  const db = getDb();
  const [group] = await db
    .select()
    .from(groupOrders)
    .where(eq(groupOrders.id, id))
    .limit(1);

  if (!group) {
    return NextResponse.json({ error: "Group order not found." }, { status: 404 });
  }
  const isHost = Boolean(requester && requester.id === group.hostUserId);
  if (!isHost && !safeTokenEqual(inviteToken, group.inviteToken)) {
    return NextResponse.json({ error: "Invalid invitation token." }, { status: 403 });
  }

  const verifiedGuestId = verifyGroupParticipantToken(participantToken, group.id);
  const authenticatedAccountId = requester ? `usr:${requester.id}` : null;

  const outcome = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(groupOrders)
      .where(and(eq(groupOrders.id, group.id), eq(groupOrders.status, "OPEN")))
      .for("update")
      .limit(1);
    if (!locked) return "CLOSED" as const;

    const [item] = await tx
      .select()
      .from(groupOrderItems)
      .where(
        and(eq(groupOrderItems.id, itemId), eq(groupOrderItems.groupOrderId, group.id))
      )
      .limit(1);
    if (!item) return "NOT_FOUND" as const;

    const ownsItem =
      isHost ||
      (authenticatedAccountId && item.participantId === authenticatedAccountId) ||
      (verifiedGuestId && item.participantId === verifiedGuestId);
    if (!ownsItem) return "FORBIDDEN" as const;

    await tx.delete(groupOrderItems).where(eq(groupOrderItems.id, item.id));
    return "OK" as const;
  });

  if (outcome === "CLOSED") {
    return NextResponse.json(
      { error: "Group order is already locked or imported." },
      { status: 400 }
    );
  }
  if (outcome === "NOT_FOUND") {
    return NextResponse.json({ error: "Item not found." }, { status: 404 });
  }
  if (outcome === "FORBIDDEN") {
    return NextResponse.json(
      { error: "You can only remove items added from your own session." },
      { status: 403 }
    );
  }
  return NextResponse.json({ ok: true });
}

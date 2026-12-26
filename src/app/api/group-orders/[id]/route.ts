import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  dishes,
  groupOrderItems,
  groupOrders,
  restaurants,
  users,
} from "@/db/schema";
import {
  resolveUserFromRequest,
  safeTokenEqual,
  verifyGroupParticipantToken,
} from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import {
  allocateFeeShares,
  calculateOrderFees,
  isRestaurantOpenForOrdering,
} from "@/lib/commerce";
import {
  findAllergenConflicts,
  isDietCompatible,
  normalizeAllergenList,
  sanitizeRestaurantText,
} from "@/lib/guardrails";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`group_get:${ip}`, 60, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait briefly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }
  const { id } = await context.params;
  const url = new URL(req.url);
  const token = url.searchParams.get("token")?.trim() || "";
  const requester = await resolveUserFromRequest(req);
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

  const isHost = Boolean(requester && requester.id === group.hostUserId);
  if (!isHost && !safeTokenEqual(token, group.inviteToken)) {
    return NextResponse.json(
      { error: "Invalid or missing group invitation token." },
      { status: 403 }
    );
  }

  if (group.expiresAt && group.expiresAt.getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "This group order link has expired." },
      { status: 410 }
    );
  }

  const [hostRow] = await db
    .select()
    .from(users)
    .where(eq(users.id, group.hostUserId))
    .limit(1);

  const cookieName = `twiggy_grp_${group.id}`;
  const cookieHeader = req.headers.get("cookie") || "";
  const cookieMatch = cookieHeader
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${cookieName}=`));
  const cookieTok = cookieMatch
    ? decodeURIComponent(cookieMatch.slice(cookieName.length + 1))
    : undefined;
  const verifiedGuestId = verifyGroupParticipantToken(cookieTok, group.id);
  const authenticatedAccountId = requester ? `usr:${requester.id}` : null;

  const items = await db
    .select({
      id: groupOrderItems.id,
      participant_id: groupOrderItems.participantId,
      contributor_name: groupOrderItems.contributorName,
      participant_diet: groupOrderItems.participantDiet,
      participant_allergens: groupOrderItems.participantAllergens,
      participant_budget: groupOrderItems.participantBudget,
      dish_id: dishes.id,
      dish_name: dishes.name,
      unit_price: dishes.price,
      veg_type: dishes.vegType,
      jain_friendly: dishes.jainFriendly,
      dish_allergens: dishes.allergens,
      quantity: groupOrderItems.quantity,
    })
    .from(groupOrderItems)
    .innerJoin(dishes, eq(groupOrderItems.dishId, dishes.id))
    .where(eq(groupOrderItems.groupOrderId, group.id));

  const rawCityRestaurants = await db
    .select()
    .from(restaurants)
    .where(and(eq(restaurants.city, group.city), eq(restaurants.isOpen, true)));
  const cityRestaurants = rawCityRestaurants.filter((r) =>
    isRestaurantOpenForOrdering(r)
  );

  const selectedRestaurant = group.restaurantId
    ? cityRestaurants.find((r) => r.id === group.restaurantId) ?? null
    : null;

  const menu = selectedRestaurant
    ? await db
        .select()
        .from(dishes)
        .where(eq(dishes.restaurantId, selectedRestaurant.id))
    : [];

  // Bill splitting per participant
  const subtotalAmount = items.reduce(
    (sum, i) => sum + i.unit_price * i.quantity,
    0
  );
  const fees = calculateOrderFees(subtotalAmount);

  const participantTotals = new Map<string, number>();
  for (const item of items) {
    const key = item.contributor_name;
    participantTotals.set(
      key,
      (participantTotals.get(key) ?? 0) + item.unit_price * item.quantity
    );
  }

  const participantSplits = allocateFeeShares(
    [...participantTotals.entries()].map(([key, subtotal]) => ({ key, subtotal })),
    fees.total_amount
  ).map((entry) => ({
    contributor_name: entry.key,
    subtotal_amount: entry.subtotal_amount,
    payable_share: entry.payable_share,
  }));

  // Union of ALL participant + host allergens & diets for group compatibility (privacy-preserving).
  const combinedAllergens = normalizeAllergenList([
    ...(hostRow?.allergens ?? []),
    ...items.flatMap((i) => i.participant_allergens ?? []),
  ]);
  const allRequiredDiets = [
    hostRow?.diet ?? "veg",
    ...items.map((i) => i.participant_diet),
  ];

  const isDishGroupCompatible = (d: (typeof menu)[number]) =>
    findAllergenConflicts(
      combinedAllergens,
      d.allergens,
      d.mayContainAllergens,
      d.sharedEquipment,
      d.name,
      d.ingredientList
    ).length === 0 && allRequiredDiets.every((dietPref) => isDietCompatible(dietPref, d));

  const compatibleMenuCount = menu.filter(isDishGroupCompatible).length;

  return NextResponse.json(
    {
    group_order: {
      id: group.id,
      hostName: group.hostName,
      city: group.city,
      restaurantId: group.restaurantId,
      status: group.status,
      expiresAt: group.expiresAt?.toISOString() ?? null,
      deadlineAt: group.deadlineAt?.toISOString() ?? null,
      isHost,
    },
    compatibility: {
      compatible_dish_count: compatibleMenuCount,
      dietary_privacy_protected: true,
    },
    selected_restaurant: selectedRestaurant
      ? {
          id: selectedRestaurant.id,
          name: selectedRestaurant.name,
          cuisine: selectedRestaurant.cuisine,
          rating: selectedRestaurant.rating,
          open_hours: selectedRestaurant.openHours,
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
      may_contain_allergens: d.mayContainAllergens,
      ingredient_list: d.ingredientList,
      shared_equipment: d.sharedEquipment,
      group_compatible: isDishGroupCompatible(d),
      price: d.price,
      rating: d.rating,
    })),
    items: items.map((i) => ({
      id: i.id,
      contributor_name: i.contributor_name,
      dish_id: i.dish_id,
      dish_name: i.dish_name,
      unit_price: i.unit_price,
      veg_type: i.veg_type,
      quantity: i.quantity,
      can_remove: Boolean(
        group.status === "OPEN" &&
          (isHost ||
            (authenticatedAccountId && i.participant_id === authenticatedAccountId) ||
            (verifiedGuestId && i.participant_id === verifiedGuestId))
      ),
    })),
    participant_splits: participantSplits,
    ...fees,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

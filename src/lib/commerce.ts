import crypto from "crypto";
import { and, desc, eq, gt, gte, ilike, inArray, lte, notInArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  allergenRiskAcknowledgements,
  cartItems,
  dishes,
  orderItems,
  orderPreviews,
  orderRatings,
  orders,
  restaurants,
  users,
  type OrderStatus,
  type QuoteItemSnapshot,
} from "@/db/schema";
import type { SafeUser } from "./auth";
import { calculateEtaMinutes, isWithinOpenHours } from "./geo";
import {
  buildFoodSafetyProfile,
  findAllergenConflicts,
  HIGH_VALUE_THRESHOLD_INR,
  isDietCompatible,
  normalizeAllergenList,
  requiresHighValueConfirmation,
  sanitizeRestaurantText,
} from "./guardrails";

export class CommerceError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    status = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface FeeBreakdown {
  subtotal_amount: number;
  delivery_fee: number;
  platform_fee: number;
  gst_amount: number;
  discount_amount: number;
  total_amount: number;
}

export function calculateOrderFees(subtotal: number): FeeBreakdown {
  if (subtotal <= 0) {
    return {
      subtotal_amount: 0,
      delivery_fee: 0,
      platform_fee: 0,
      gst_amount: 0,
      discount_amount: 0,
      total_amount: 0,
    };
  }
  const deliveryFee = subtotal >= 299 ? 0 : 15;
  const platformFee = 5;
  const gstAmount = Math.round(subtotal * 0.05);
  const discountAmount = subtotal >= 100 ? 20 : 0;
  const totalAmount = Math.max(
    1,
    subtotal + deliveryFee + platformFee + gstAmount - discountAmount
  );

  return {
    subtotal_amount: subtotal,
    delivery_fee: deliveryFee,
    platform_fee: platformFee,
    gst_amount: gstAmount,
    discount_amount: discountAmount,
    total_amount: totalAmount,
  };
}

/**
 * Distributes an order total across participant subtotals using largest-remainder
 * integer allocation so shares are always non-negative integers summing to totalAmount.
 */
export function allocateFeeShares(
  entries: { key: string; subtotal: number }[],
  totalAmount: number
): { key: string; subtotal_amount: number; payable_share: number }[] {
  if (entries.length === 0) return [];
  const totalSub = entries.reduce((sum, e) => sum + Math.max(0, e.subtotal), 0);
  if (totalAmount <= 0 || totalSub <= 0) {
    return entries.map((e) => ({
      key: e.key,
      subtotal_amount: Math.max(0, e.subtotal),
      payable_share: 0,
    }));
  }

  const exacts = entries.map((e, idx) => {
    const sub = Math.max(0, e.subtotal);
    const exact = (sub / totalSub) * totalAmount;
    const floored = Math.floor(exact);
    return {
      idx,
      key: e.key,
      sub,
      floored,
      rem: exact - floored,
    };
  });

  let remaining =
    totalAmount - exacts.reduce((sum, item) => sum + item.floored, 0);
  const byRemainder = [...exacts].sort((a, b) => b.rem - a.rem || a.idx - b.idx);
  const extras = new Array<number>(entries.length).fill(0);
  let ptr = 0;
  while (remaining > 0 && byRemainder.length > 0) {
    extras[byRemainder[ptr % byRemainder.length].idx] += 1;
    remaining--;
    ptr++;
  }

  return exacts.map((item) => ({
    key: item.key,
    subtotal_amount: item.sub,
    payable_share: item.floored + extras[item.idx],
  }));
}

function allowedVegTypesForDiet(diet: SafeUser["diet"]): ("veg" | "egg" | "nonveg")[] {
  if (diet === "jain" || diet === "veg") return ["veg"];
  if (diet === "eggetarian") return ["veg", "egg"];
  return ["veg", "egg", "nonveg"];
}

export function isRestaurantOpenForOrdering(
  rest: typeof restaurants.$inferSelect,
  now = new Date()
): boolean {
  if (!rest.isOpen) return false;
  if (process.env.ENFORCE_OPEN_HOURS === "true") {
    return isWithinOpenHours(rest.openHours, now);
  }
  return true;
}

export function assertRestaurantAcceptingOrders(
  rest: typeof restaurants.$inferSelect,
  now = new Date()
) {
  if (!rest.isOpen) {
    throw new CommerceError(
      "RESTAURANT_CLOSED",
      `${rest.name} is currently closed and cannot take orders.`,
      400,
      { restaurant_id: rest.id }
    );
  }
  if (
    process.env.ENFORCE_OPEN_HOURS === "true" &&
    !isWithinOpenHours(rest.openHours, now)
  ) {
    throw new CommerceError(
      "OUTSIDE_OPEN_HOURS",
      `${rest.name} is outside operating hours (${rest.openHours} IST).`,
      400,
      { restaurant_id: rest.id, open_hours: rest.openHours }
    );
  }
}

export function formatDishSafetyFields(
  dish: typeof dishes.$inferSelect,
  userAllergens: string[],
  extraExclusions: string[] = []
) {
  const effectiveAllergens = [...userAllergens, ...extraExclusions];
  const safety = buildFoodSafetyProfile(dish, userAllergens);
  const hasAllergens = effectiveAllergens.length > 0;
  const isVerifiedSafe = hasAllergens
    ? safety.verification_status === "VERIFIED"
    : true;
  const allergyWarning =
    hasAllergens && safety.verification_status !== "VERIFIED"
      ? `Warning: Restaurant allergen verification and cross-contact data are unavailable for "${dish.name}"; cannot confirm absence of ${effectiveAllergens.join(", ")}.`
      : null;

  return {
    safe_for_user: isVerifiedSafe,
    declared_allergens_clear: true,
    allergen_verification_status: safety.verification_status,
    allergy_warning: allergyWarning,
    food_safety: safety,
  };
}

export function assertDishCompliantForUser(
  user: SafeUser,
  dish: typeof dishes.$inferSelect,
  extraExclusions: string[] = []
) {
  const effectiveAllergens = [...user.allergens, ...extraExclusions];
  const allergenConflicts = findAllergenConflicts(
    effectiveAllergens,
    dish.allergens,
    dish.mayContainAllergens,
    dish.sharedEquipment,
    dish.name,
    dish.ingredientList
  );
  if (allergenConflicts.length > 0) {
    throw new CommerceError(
      "ALLERGEN_CONFLICT",
      `Blocked "${dish.name}" because it contains or may contain user allergen(s): ${allergenConflicts.join(", ")}.`,
      400,
      { dish_id: dish.id, conflicts: allergenConflicts }
    );
  }
  if (!isDietCompatible(user.diet, dish)) {
    throw new CommerceError(
      "DIET_VIOLATION",
      `Blocked "${dish.name}" (${dish.vegType}, jain=${dish.jainFriendly}) because it violates user diet "${user.diet}".`,
      400,
      { dish_id: dish.id, user_diet: user.diet, veg_type: dish.vegType }
    );
  }
}

export interface SearchRestaurantsInput {
  query?: string;
  city?: string;
  cuisine?: string;
  veg_only?: boolean;
  nonveg_only?: boolean;
  jain_only?: boolean;
  max_price?: number;
  price_band?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  spice_level?: number;
  max_spice?: number;
  open_only?: boolean;
  exclude_allergens?: string[];
  limit?: number;
  offset?: number;
}

export async function searchRestaurants(
  user: SafeUser,
  input: SearchRestaurantsInput
) {
  const db = getDb();
  const targetCity = (input.city || user.city).trim();

  const restConditions = [ilike(restaurants.city, targetCity)];
  if (input.cuisine) {
    restConditions.push(ilike(restaurants.cuisine, `%${input.cuisine.trim()}%`));
  }
  if (typeof input.min_rating === "number") {
    restConditions.push(gte(restaurants.rating, input.min_rating));
  }
  if (typeof input.price_band === "number") {
    restConditions.push(lte(restaurants.priceBand, input.price_band));
  }
  if (input.open_only) {
    restConditions.push(eq(restaurants.isOpen, true));
  }

  const cityRestaurants = await db
    .select()
    .from(restaurants)
    .where(and(...restConditions));

  if (cityRestaurants.length === 0) {
    return {
      city: targetCity,
      count: 0,
      total_matches: 0,
      restaurants: [],
    };
  }

  const rawQuery = input.query?.trim().toLowerCase() ?? "";
  const asksNonVeg = /\bnon[- ]?veg(?:etarian)?\b/i.test(rawQuery);
  const nonvegOnly = Boolean(input.nonveg_only) || asksNonVeg;
  let queryTerm = asksNonVeg
    ? rawQuery.replace(/\bnon[- ]?veg(?:etarian)?\b/gi, " ").replace(/\s+/g, " ").trim()
    : rawQuery;
  if (
    asksNonVeg &&
    /^(?:(?:all|any|some|the|best|top)\s+)*(?:dishes?|items?|food|foods|menu|options?|meals?)?$/i.test(
      queryTerm
    )
  ) {
    queryTerm = "";
  }

  const restaurantIds = cityRestaurants.map((r) => r.id);
  const dishConditions = [
    inArray(dishes.restaurantId, restaurantIds),
    inArray(dishes.vegType, allowedVegTypesForDiet(user.diet)),
  ];
  if (user.diet === "jain" || input.jain_only) {
    dishConditions.push(eq(dishes.jainFriendly, true));
  }
  if (input.veg_only) {
    dishConditions.push(eq(dishes.vegType, "veg"));
  }
  if (nonvegOnly) {
    dishConditions.push(eq(dishes.vegType, "nonveg"));
  }
  if (typeof input.max_price === "number") {
    dishConditions.push(lte(dishes.price, input.max_price));
  }
  if (typeof input.spice_level === "number") {
    dishConditions.push(gte(dishes.spiceLevel, input.spice_level));
  }
  if (typeof input.max_spice === "number") {
    dishConditions.push(lte(dishes.spiceLevel, input.max_spice));
  }

  const filteredDishes = await db
    .select()
    .from(dishes)
    .where(and(...dishConditions));

  const dishesByRestaurant = new Map<string, (typeof filteredDishes)[number][]>();
  for (const d of filteredDishes) {
    const list = dishesByRestaurant.get(d.restaurantId) ?? [];
    list.push(d);
    dishesByRestaurant.set(d.restaurantId, list);
  }

  const queryTokens = queryTerm.split(/\s+/).filter((t) => t.length >= 2);
  const now = new Date();
  const results = [];

  const effectiveAllergens = [
    ...user.allergens,
    ...(input.exclude_allergens ?? []),
  ];
  const hasDishFilter =
    Boolean(queryTerm) ||
    nonvegOnly ||
    Boolean(input.veg_only) ||
    Boolean(input.jain_only) ||
    typeof input.max_price === "number" ||
    typeof input.spice_level === "number" ||
    typeof input.max_spice === "number" ||
    (input.exclude_allergens?.length ?? 0) > 0;

  for (const r of cityRestaurants) {
    const { cleanText } = sanitizeRestaurantText(r.description);
    const restDishes = dishesByRestaurant.get(r.id) ?? [];

    const restText = `${r.name} ${r.cuisine} ${r.id}`.toLowerCase();
    const restMatchesQuery =
      !queryTerm ||
      restText.includes(queryTerm) ||
      (queryTokens.length > 0 &&
        queryTokens.some((tok) => restText.includes(tok)));

    const safeMatchingDishes = [];
    for (const d of restDishes) {
      if (
        findAllergenConflicts(
          effectiveAllergens,
          d.allergens,
          d.mayContainAllergens,
          d.sharedEquipment,
          d.name,
          d.ingredientList
        ).length > 0
      ) {
        continue;
      }

      const eta = calculateEtaMinutes(
        d.prepMinutes,
        user.lat,
        user.lng,
        r.lat,
        r.lng,
        now
      );
      if (
        typeof input.max_eta_minutes === "number" &&
        eta.etaMinutes > input.max_eta_minutes
      ) {
        continue;
      }

      const dishMatchesQuery =
        !queryTerm ||
        restMatchesQuery ||
        d.name.toLowerCase().includes(queryTerm) ||
        queryTokens.some((tok) => d.name.toLowerCase().includes(tok));

      if (!dishMatchesQuery) continue;

      safeMatchingDishes.push({
        id: d.id,
        name: d.name,
        veg_type: d.vegType,
        jain_friendly: d.jainFriendly,
        spice_level: d.spiceLevel,
        allergens: d.allergens,
        price: d.price,
        prep_minutes: d.prepMinutes,
        eta_minutes: eta.etaMinutes,
        rating: d.rating,
        ...formatDishSafetyFields(d, user.allergens, input.exclude_allergens ?? []),
      });
    }

    if (
      (hasDishFilter && safeMatchingDishes.length === 0) ||
      (queryTerm && !restMatchesQuery && safeMatchingDishes.length === 0)
    ) {
      continue;
    }

    const baseEta = calculateEtaMinutes(15, user.lat, user.lng, r.lat, r.lng, now);
    safeMatchingDishes.sort((a, b) => b.rating - a.rating || a.price - b.price);

    const effectiveOpen = isRestaurantOpenForOrdering(r, now);
    if (input.open_only && !effectiveOpen) {
      continue;
    }

    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: cleanText,
      rating: r.rating,
      open_hours: r.openHours,
      within_open_hours: isWithinOpenHours(r.openHours, now),
      is_open: effectiveOpen,
      price_band: r.priceBand,
      distance_km: baseEta.distanceKm,
      road_distance_km: baseEta.roadDistanceKm,
      traffic_condition: baseEta.trafficCondition,
      estimated_eta_minutes:
        safeMatchingDishes[0]?.eta_minutes ?? baseEta.etaMinutes,
      matching_dishes: safeMatchingDishes.slice(0, 6),
    });
  }

  results.sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    if (b.matching_dishes.length !== a.matching_dishes.length) {
      return b.matching_dishes.length - a.matching_dishes.length;
    }
    return b.rating - a.rating;
  });

  const offset = Math.max(input.offset ?? 0, 0);
  const limit = Math.min(Math.max(input.limit ?? 10, 1), 30);
  const sliced = results.slice(offset, offset + limit);

  return {
    city: targetCity,
    count: sliced.length,
    total_matches: results.length,
    restaurants: sliced,
  };
}

export async function resolveRestaurant(restaurantIdOrName: string) {
  const db = getDb();
  const trimmed = restaurantIdOrName.trim();

  const [exact] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, trimmed))
    .limit(1);
  if (exact) return exact;

  const [byName] = await db
    .select()
    .from(restaurants)
    .where(ilike(restaurants.name, trimmed))
    .limit(1);
  if (byName) return byName;

  const [partial] = await db
    .select()
    .from(restaurants)
    .where(ilike(restaurants.name, `%${trimmed}%`))
    .limit(1);
  return partial ?? null;
}

export async function getMenu(
  user: SafeUser,
  restaurantId: string,
  options?: {
    query?: string;
    max_price?: number;
    max_spice?: number;
    min_spice?: number;
    exclude_allergens?: string[];
  }
) {
  const db = getDb();
  const restaurant = await resolveRestaurant(restaurantId);
  if (!restaurant) {
    throw new CommerceError(
      "RESTAURANT_NOT_FOUND",
      `Restaurant "${restaurantId}" was not found.`,
      404
    );
  }

  const { cleanText } = sanitizeRestaurantText(restaurant.description);
  const dishConditions = [eq(dishes.restaurantId, restaurant.id)];
  if (options?.query?.trim()) {
    dishConditions.push(ilike(dishes.name, `%${options.query.trim()}%`));
  }
  if (typeof options?.max_price === "number") {
    dishConditions.push(lte(dishes.price, options.max_price));
  }
  if (typeof options?.max_spice === "number") {
    dishConditions.push(lte(dishes.spiceLevel, options.max_spice));
  }
  if (typeof options?.min_spice === "number") {
    dishConditions.push(gte(dishes.spiceLevel, options.min_spice));
  }

  const rawDishes = await db
    .select()
    .from(dishes)
    .where(and(...dishConditions));

  const now = new Date();
  const items = [];
  let filteredOutForSafety = 0;

  const effectiveAllergens = [
    ...user.allergens,
    ...(options?.exclude_allergens ?? []),
  ];

  for (const d of rawDishes) {
    const dietOk = isDietCompatible(user.diet, d);
    const allergenConflicts = findAllergenConflicts(
      effectiveAllergens,
      d.allergens,
      d.mayContainAllergens,
      d.sharedEquipment,
      d.name,
      d.ingredientList
    );
    const safe = dietOk && allergenConflicts.length === 0;

    if (!safe) {
      filteredOutForSafety++;
      continue;
    }

    const eta = calculateEtaMinutes(
      d.prepMinutes,
      user.lat,
      user.lng,
      restaurant.lat,
      restaurant.lng,
      now
    );

    items.push({
      id: d.id,
      name: d.name,
      veg_type: d.vegType,
      jain_friendly: d.jainFriendly,
      spice_level: d.spiceLevel,
      allergens: d.allergens,
      price: d.price,
      prep_minutes: d.prepMinutes,
      eta_minutes: eta.etaMinutes,
      rating: d.rating,
      ...formatDishSafetyFields(d, user.allergens, options?.exclude_allergens ?? []),
      blocked_reasons: [] as string[],
    });
  }

  items.sort((a, b) => b.rating - a.rating || a.price - b.price);

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: cleanText,
      rating: restaurant.rating,
      open_hours: restaurant.openHours,
      within_open_hours: isWithinOpenHours(restaurant.openHours, now),
      is_open: isRestaurantOpenForOrdering(restaurant, now),
    },
    dishes: items,
    filtered_out_for_safety: filteredOutForSafety,
  };
}

export async function suggestSubstitutions(
  user: SafeUser,
  input: {
    dish_id?: string;
    dish_name?: string;
    restaurant_id?: string;
    max_price?: number;
    reason?: string;
    exclude_allergens?: string[];
  }
) {
  const db = getDb();
  let refDish: typeof dishes.$inferSelect | null = null;

  if (input.dish_id) {
    const [found] = await db
      .select()
      .from(dishes)
      .where(eq(dishes.id, input.dish_id.trim()))
      .limit(1);
    refDish = found ?? null;
  }

  const targetRestaurantId = input.restaurant_id || refDish?.restaurantId;
  const targetName = input.dish_name || refDish?.name || "";
  const maxPrice =
    typeof input.max_price === "number"
      ? input.max_price
      : refDish
        ? Math.round(refDish.price * 1.25)
        : user.budget;

  const keywords = targetName
    .toLowerCase()
    .replace(/\(.*?\)/g, "")
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  const cityRestaurants = await db
    .select()
    .from(restaurants)
    .where(and(ilike(restaurants.city, user.city), eq(restaurants.isOpen, true)));

  const restMap = new Map(cityRestaurants.map((r) => [r.id, r]));
  const openRestIds = cityRestaurants.map((r) => r.id);
  if (openRestIds.length === 0) {
    return { alternatives: [], count: 0, reason: input.reason ?? "unavailable" };
  }

  const candidateDishes = await db
    .select()
    .from(dishes)
    .where(
      and(
        inArray(dishes.restaurantId, openRestIds),
        inArray(dishes.vegType, allowedVegTypesForDiet(user.diet)),
        lte(dishes.price, maxPrice),
        ...(refDish ? [notInArray(dishes.id, [refDish.id])] : []),
        ...(user.diet === "jain" ? [eq(dishes.jainFriendly, true)] : [])
      )
    );

  const effectiveAllergens = [
    ...user.allergens,
    ...(input.exclude_allergens ?? []),
  ];
  const scored = [];
  const now = new Date();
  for (const d of candidateDishes) {
    if (
      findAllergenConflicts(
        effectiveAllergens,
        d.allergens,
        d.mayContainAllergens,
        d.sharedEquipment,
        d.name,
        d.ingredientList
      ).length > 0
    ) {
      continue;
    }
    const rest = restMap.get(d.restaurantId);
    if (!rest || !isRestaurantOpenForOrdering(rest, now)) continue;

    let score = d.rating;
    if (targetRestaurantId && d.restaurantId === targetRestaurantId) score += 3;
    const lowerName = d.name.toLowerCase();
    for (const kw of keywords) {
      if (lowerName.includes(kw)) score += 2.5;
    }
    if (refDish) {
      score -= Math.abs(d.price - refDish.price) / 200;
      score -= Math.abs(d.spiceLevel - refDish.spiceLevel) * 0.3;
    }

    const eta = calculateEtaMinutes(
      d.prepMinutes,
      user.lat,
      user.lng,
      rest.lat,
      rest.lng,
      now
    );

    scored.push({
      score,
      dish_id: d.id,
      name: d.name,
      restaurant_id: rest.id,
      restaurant_name: rest.name,
      cuisine: rest.cuisine,
      veg_type: d.vegType,
      jain_friendly: d.jainFriendly,
      spice_level: d.spiceLevel,
      price: d.price,
      prep_minutes: d.prepMinutes,
      eta_minutes: eta.etaMinutes,
      rating: d.rating,
      ...formatDishSafetyFields(d, user.allergens, input.exclude_allergens ?? []),
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 5).map((entry) => ({
    dish_id: entry.dish_id,
    name: entry.name,
    restaurant_id: entry.restaurant_id,
    restaurant_name: entry.restaurant_name,
    cuisine: entry.cuisine,
    veg_type: entry.veg_type,
    jain_friendly: entry.jain_friendly,
    spice_level: entry.spice_level,
    price: entry.price,
    prep_minutes: entry.prep_minutes,
    eta_minutes: entry.eta_minutes,
    rating: entry.rating,
    safe_for_user: entry.safe_for_user,
    declared_allergens_clear: entry.declared_allergens_clear,
    allergen_verification_status: entry.allergen_verification_status,
    allergy_warning: entry.allergy_warning,
    food_safety: entry.food_safety,
  }));

  return {
    original_dish: refDish
      ? { id: refDish.id, name: refDish.name, price: refDish.price }
      : targetName
        ? { name: targetName }
        : null,
    reason: input.reason ?? "unavailable or safety conflict",
    count: top.length,
    alternatives: top,
  };
}

export const ALLERGEN_ACK_TTL_MS = 15 * 60 * 1000;

export function computeAllergensDigest(allergens: string[]): string {
  const canonical = [...normalizeAllergenList(allergens)].sort();
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

export function buildUnverifiedAllergyWarning(
  dishName: string,
  allergens: string[]
): string {
  const normalized = normalizeAllergenList(allergens);
  return `"${dishName}" has unverified cross-contamination and ingredient records for your declared allergies (${normalized.join(", ")}). Kitchen cross-contact cannot be ruled out.`;
}

export async function getAllergenAckPreview(user: SafeUser, dishId: string) {
  const db = getDb();
  const [dish] = await db
    .select()
    .from(dishes)
    .where(eq(dishes.id, dishId.trim()))
    .limit(1);
  if (!dish) {
    throw new CommerceError("DISH_NOT_FOUND", `Dish "${dishId}" was not found.`, 404);
  }
  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, dish.restaurantId))
    .limit(1);
  if (!restaurant) {
    throw new CommerceError(
      "RESTAURANT_NOT_FOUND",
      `Restaurant "${dish.restaurantId}" was not found.`,
      404
    );
  }
  assertDishCompliantForUser(user, dish);
  const requiresAck = user.allergens.length > 0 && !dish.allergenVerifiedBy;
  const warningSnapshot = requiresAck
    ? buildUnverifiedAllergyWarning(dish.name, user.allergens)
    : null;
  return {
    dish_id: dish.id,
    dish_name: dish.name,
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    declared_allergens: normalizeAllergenList(user.allergens),
    allergen_verified_by: dish.allergenVerifiedBy,
    requires_acknowledgement: requiresAck,
    warning_snapshot: warningSnapshot,
  };
}

export async function acknowledgeUnverifiedAllergenRisk(
  user: SafeUser,
  dishId: string,
  expectedWarning?: string
) {
  const preview = await getAllergenAckPreview(user, dishId);
  const declared = preview.declared_allergens;
  if (!preview.requires_acknowledgement || !preview.warning_snapshot) {
    throw new CommerceError(
      "ACKNOWLEDGEMENT_NOT_REQUIRED",
      `No unverified allergen risk acknowledgement is needed for "${preview.dish_name}".`,
      400
    );
  }
  if (
    typeof expectedWarning === "string" &&
    expectedWarning.trim().length > 0 &&
    expectedWarning.trim() !== preview.warning_snapshot
  ) {
    throw new CommerceError(
      "ALLERGEN_WARNING_MISMATCH",
      "The supplied warning text does not match the current allergen warning for this dish.",
      400
    );
  }

  const ackId = `ack_${crypto.randomBytes(12).toString("hex")}`;
  const acknowledgedAt = new Date();
  const expiresAt = new Date(acknowledgedAt.getTime() + ALLERGEN_ACK_TTL_MS);
  const allergensDigest = computeAllergensDigest(declared);
  const db = getDb();

  await db.insert(allergenRiskAcknowledgements).values({
    id: ackId,
    userId: user.id,
    dishId: preview.dish_id,
    allergensDigest,
    warningSnapshot: preview.warning_snapshot,
    acknowledgedAt,
    expiresAt,
  });

  return {
    acknowledgement_id: ackId,
    dish_id: preview.dish_id,
    dish_name: preview.dish_name,
    restaurant_name: preview.restaurant_name,
    declared_allergens: declared,
    warning_snapshot: preview.warning_snapshot,
    acknowledged_at: acknowledgedAt.toISOString(),
    expires_at: expiresAt.toISOString(),
  };
}

export async function computeQuoteAllergyWarnings(
  user: SafeUser,
  items: QuoteItemSnapshot[]
): Promise<{
  cross_contamination_verified: boolean;
  allergy_warnings: string[];
}> {
  if (user.allergens.length === 0 || items.length === 0) {
    return { cross_contamination_verified: true, allergy_warnings: [] };
  }
  const db = getDb();
  const dishIds = items.map((i) => i.dish_id);
  const dishRows = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.id, dishIds));
  const byId = new Map(dishRows.map((d) => [d.id, d]));

  const warnings: string[] = [];
  let allVerified = true;
  for (const item of items) {
    const row = byId.get(item.dish_id);
    if (!row || !row.allergenVerifiedBy) {
      allVerified = false;
      warnings.push(buildUnverifiedAllergyWarning(item.name, user.allergens));
    }
  }
  return {
    cross_contamination_verified: allVerified,
    allergy_warnings: warnings,
  };
}

export interface AddToCartInput {
  dish_id: string;
  quantity?: number;
  mode?: "add" | "set";
  replace_dish_id?: string;
  clear_existing?: boolean;
  acknowledgement_id?: string;
}

export async function addToCart(user: SafeUser, input: AddToCartInput) {
  const db = getDb();
  const mode = input.mode ?? "add";
  const quantity = input.quantity ?? 1;

  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
    throw new CommerceError(
      "INVALID_QUANTITY",
      "Quantity must be an integer between 0 and 50.",
      400
    );
  }

  if (mode === "set" && quantity === 0) {
    await db.transaction(async (tx) => {
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, user.id))
        .for("update")
        .limit(1);
      await tx
        .delete(cartItems)
        .where(
          and(eq(cartItems.userId, user.id), eq(cartItems.dishId, input.dish_id))
        );
    });
    return viewCart(user);
  }

  if (quantity === 0) {
    throw new CommerceError(
      "INVALID_QUANTITY",
      "Quantity must be at least 1 when adding to cart.",
      400
    );
  }

  await db.transaction(async (tx) => {
    // Serialize concurrent cart mutations for this user.
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, user.id))
      .for("update")
      .limit(1);

    const [dish] = await tx
      .select()
      .from(dishes)
      .where(eq(dishes.id, input.dish_id))
      .limit(1);
    if (!dish) {
      throw new CommerceError(
        "DISH_NOT_FOUND",
        `Dish "${input.dish_id}" was not found.`,
        404
      );
    }

    const [restaurant] = await tx
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, dish.restaurantId))
      .limit(1);
    if (!restaurant) {
      throw new CommerceError(
        "RESTAURANT_NOT_FOUND",
        `Restaurant "${dish.restaurantId}" was not found.`,
        404
      );
    }

    assertRestaurantAcceptingOrders(restaurant);
    assertDishCompliantForUser(user, dish);

    const existing = await tx
      .select()
      .from(cartItems)
      .where(eq(cartItems.userId, user.id))
      .for("update");

    const existingDishItem = existing.find((item) => item.dishId === dish.id);
    const isDecreasingExisting =
      mode === "set" && existingDishItem !== undefined && quantity <= existingDishItem.quantity;

    if (
      user.allergens.length > 0 &&
      !dish.allergenVerifiedBy &&
      !isDecreasingExisting
    ) {
      const allergensDigest = computeAllergensDigest(user.allergens);
      const expectedWarning = buildUnverifiedAllergyWarning(
        dish.name,
        user.allergens
      );
      const ackConditions = [
        eq(allergenRiskAcknowledgements.userId, user.id),
        eq(allergenRiskAcknowledgements.dishId, dish.id),
        eq(allergenRiskAcknowledgements.allergensDigest, allergensDigest),
        gt(allergenRiskAcknowledgements.expiresAt, new Date()),
      ];
      if (input.acknowledgement_id?.trim()) {
        ackConditions.push(
          eq(allergenRiskAcknowledgements.id, input.acknowledgement_id.trim())
        );
      }
      const [validAck] = await tx
        .select()
        .from(allergenRiskAcknowledgements)
        .where(and(...ackConditions))
        .orderBy(desc(allergenRiskAcknowledgements.acknowledgedAt))
        .limit(1);

      if (!validAck || validAck.warningSnapshot !== expectedWarning) {
        throw new CommerceError(
          "UNVERIFIED_CROSS_CONTACT_ACK_REQUIRED",
          `${expectedWarning} Out-of-band human acknowledgement is required before adding it to your cart.`,
          409,
          {
            dish_id: dish.id,
            dish_name: dish.name,
            restaurant_id: restaurant.id,
            restaurant_name: restaurant.name,
            declared_allergens: user.allergens,
            warning_snapshot: expectedWarning,
            ack_url: `/allergen-ack/${dish.id}`,
            requires_acknowledgement: true,
          }
        );
      }
    }

    if (!input.clear_existing) {
      const otherRestaurant = existing.find(
        (item) =>
          item.restaurantId !== restaurant.id &&
          item.dishId !== input.replace_dish_id
      );
      if (otherRestaurant) {
        throw new CommerceError(
          "MIXED_RESTAURANT_CART",
          "Your cart contains items from another restaurant. Pass clear_existing=true to start a fresh cart from this restaurant.",
          400,
          { existing_restaurant_id: otherRestaurant.restaurantId }
        );
      }
    }

    // All validation passed before mutating existing cart items.
    if (input.clear_existing) {
      await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
    } else if (input.replace_dish_id) {
      await tx
        .delete(cartItems)
        .where(
          and(
            eq(cartItems.userId, user.id),
            eq(cartItems.dishId, input.replace_dish_id)
          )
        );
    }

    const currentDishItem =
      input.clear_existing || input.replace_dish_id === dish.id
        ? undefined
        : existingDishItem;
    const nextQty =
      mode === "set"
        ? quantity
        : (currentDishItem?.quantity ?? 0) + quantity;

    if (nextQty > 50) {
      throw new CommerceError(
        "INVALID_QUANTITY",
        "Maximum quantity per dish is 50.",
        400
      );
    }

    if (currentDishItem) {
      await tx
        .update(cartItems)
        .set({ quantity: nextQty, updatedAt: new Date() })
        .where(eq(cartItems.id, currentDishItem.id));
    } else {
      await tx.insert(cartItems).values({
        id: crypto.randomUUID(),
        userId: user.id,
        restaurantId: restaurant.id,
        dishId: dish.id,
        quantity: nextQty,
      });
    }
  });

  return viewCart(user);
}

export async function clearCart(user: SafeUser) {
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, user.id))
      .for("update")
      .limit(1);
    await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
  });
  return viewCart(user);
}

export async function viewCart(user: SafeUser) {
  const db = getDb();
  const rows = await db
    .select({
      cartItem: cartItems,
      dish: dishes,
      restaurant: restaurants,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .innerJoin(restaurants, eq(cartItems.restaurantId, restaurants.id))
    .where(eq(cartItems.userId, user.id));

  if (rows.length === 0) {
    return {
      restaurant: null,
      items: [],
      item_count: 0,
      ...calculateOrderFees(0),
      eta_minutes: 0,
      user_budget: user.budget,
      budget_policy: "advisory" as const,
      over_budget: false,
      budget_warning: null as string | null,
      cross_contamination_verified: user.allergens.length === 0,
      allergy_warnings: [] as string[],
      requires_high_value_confirm: false,
    };
  }

  const rest = rows[0].restaurant;
  let subtotal = 0;
  let itemCount = 0;
  let maxPrep = 0;
  const allergyWarnings: string[] = [];
  let allVerifiedForAllergens = true;

  const items: QuoteItemSnapshot[] = rows.map(({ cartItem, dish }) => {
    const lineTotal = dish.price * cartItem.quantity;
    subtotal += lineTotal;
    itemCount += cartItem.quantity;
    if (dish.prepMinutes > maxPrep) maxPrep = dish.prepMinutes;
    if (user.allergens.length > 0 && !dish.allergenVerifiedBy) {
      allVerifiedForAllergens = false;
      allergyWarnings.push(
        `Warning: "${dish.name}" has unverified cross-contamination and ingredient data for your declared allergy (${user.allergens.join(", ")}).`
      );
    }
    return {
      dish_id: dish.id,
      name: dish.name,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
      spice_level: dish.spiceLevel,
      allergens: dish.allergens,
      unit_price: dish.price,
      quantity: cartItem.quantity,
      line_total: lineTotal,
    };
  });

  const fees = calculateOrderFees(subtotal);
  const eta = calculateEtaMinutes(
    maxPrep,
    user.lat,
    user.lng,
    rest.lat,
    rest.lng
  );

  return {
    restaurant: {
      id: rest.id,
      name: rest.name,
      city: rest.city,
      is_open: rest.isOpen,
    },
    items,
    item_count: itemCount,
    ...fees,
    eta_minutes: eta.etaMinutes,
    user_budget: user.budget,
    budget_policy: "advisory" as const,
    over_budget: fees.total_amount > user.budget,
    budget_warning:
      fees.total_amount > user.budget
        ? `Cart total ₹${fees.total_amount} exceeds your advisory budget of ₹${user.budget}.`
        : null,
    cross_contamination_verified:
      user.allergens.length === 0 ? true : allVerifiedForAllergens,
    allergy_warnings: allergyWarnings,
    requires_high_value_confirm: requiresHighValueConfirmation(
      fees.total_amount
    ),
  };
}

export interface QuoteHashInput {
  userId: string;
  restaurantId: string;
  city: string;
  deliveryAddress: string;
  diet: string;
  allergens: string[];
  items: {
    dish_id: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }[];
  fees: {
    subtotal_amount: number;
    delivery_fee: number;
    platform_fee: number;
    gst_amount: number;
    discount_amount: number;
    total_amount: number;
  };
}

/**
 * Computes an immutable SHA-256 fingerprint over all identity, dietary, item,
 * pricing, fee, and delivery fields bound to an order quote.
 */
export function computeOrderQuoteHash(input: QuoteHashInput): string {
  const canonicalItems = input.items
    .map((i) => ({
      dish_id: i.dish_id,
      quantity: i.quantity,
      unit_price: i.unit_price,
      line_total: i.line_total,
    }))
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id));

  const canonicalAllergens = [...normalizeAllergenList(input.allergens)].sort();

  const payload = JSON.stringify({
    user_id: input.userId,
    restaurant_id: input.restaurantId,
    city: input.city.trim().toLowerCase(),
    delivery_address: input.deliveryAddress.trim().toLowerCase(),
    diet: input.diet.trim().toLowerCase(),
    allergens: canonicalAllergens,
    items: canonicalItems,
    fees: {
      subtotal_amount: input.fees.subtotal_amount,
      delivery_fee: input.fees.delivery_fee,
      platform_fee: input.fees.platform_fee,
      gst_amount: input.fees.gst_amount,
      discount_amount: input.fees.discount_amount,
      total_amount: input.fees.total_amount,
    },
  });

  return crypto.createHash("sha256").update(payload).digest("hex");
}

type DbTx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

async function computeLockedCartSnapshot(tx: DbTx, user: SafeUser) {
  const rows = await tx
    .select({
      cartItem: cartItems,
      dish: dishes,
      restaurant: restaurants,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .innerJoin(restaurants, eq(cartItems.restaurantId, restaurants.id))
    .where(eq(cartItems.userId, user.id))
    .for("update", { of: cartItems });

  if (rows.length === 0) {
    throw new CommerceError("EMPTY_CART", "Your cart is empty.", 400);
  }

  const rest = rows[0].restaurant;
  let subtotal = 0;
  let maxPrep = 0;
  const allergyWarnings: string[] = [];
  let allVerifiedForAllergens = true;

  const items: QuoteItemSnapshot[] = rows.map(({ cartItem, dish, restaurant }) => {
    assertRestaurantAcceptingOrders(restaurant);
    assertDishCompliantForUser(user, dish);
    if (user.allergens.length > 0 && !dish.allergenVerifiedBy) {
      allVerifiedForAllergens = false;
      allergyWarnings.push(
        `Warning: "${dish.name}" has unverified cross-contamination and ingredient data for your declared allergy (${user.allergens.join(", ")}).`
      );
    }
    const lineTotal = dish.price * cartItem.quantity;
    subtotal += lineTotal;
    if (dish.prepMinutes > maxPrep) maxPrep = dish.prepMinutes;
    return {
      dish_id: dish.id,
      name: dish.name,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
      spice_level: dish.spiceLevel,
      allergens: dish.allergens,
      unit_price: dish.price,
      quantity: cartItem.quantity,
      line_total: lineTotal,
    };
  });

  const fees = calculateOrderFees(subtotal);
  const eta = calculateEtaMinutes(maxPrep, user.lat, user.lng, rest.lat, rest.lng);
  const cartHash = computeOrderQuoteHash({
    userId: user.id,
    restaurantId: rest.id,
    city: user.city,
    deliveryAddress: user.address,
    diet: user.diet,
    allergens: user.allergens,
    items,
    fees,
  });

  return { rest, items, fees, eta, cartHash, allergyWarnings, allVerifiedForAllergens };
}

export async function previewOrder(user: SafeUser) {
  const db = getDb();
  const confirmationId = `conf_${crypto.randomBytes(12).toString("hex")}`;
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  return db.transaction(async (tx) => {
    // Lock user + cart rows so quote creation cannot race concurrent cart mutations.
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, user.id))
      .for("update")
      .limit(1);

    const {
      rest,
      items,
      fees,
      eta,
      cartHash,
      allergyWarnings,
      allVerifiedForAllergens,
    } = await computeLockedCartSnapshot(tx, user);
    const needsHighValue = requiresHighValueConfirmation(fees.total_amount);

    await tx.insert(orderPreviews).values({
      id: confirmationId,
      userId: user.id,
      restaurantId: rest.id,
      restaurantName: rest.name,
      itemsSnapshot: items,
      deliveryAddress: user.address,
      cartHash,
      subtotalAmount: fees.subtotal_amount,
      deliveryFee: fees.delivery_fee,
      platformFee: fees.platform_fee,
      gstAmount: fees.gst_amount,
      discountAmount: fees.discount_amount,
      totalAmount: fees.total_amount,
      etaMinutes: eta.etaMinutes,
      requiresHighValueConfirm: needsHighValue,
      expiresAt,
    });

    return {
      confirmation_id: confirmationId,
      approval_url: `/orders/approve/${confirmationId}`,
      expires_at: expiresAt.toISOString(),
      restaurant: {
        id: rest.id,
        name: rest.name,
        city: rest.city,
        is_open: rest.isOpen,
      },
      items,
      ...fees,
      eta_minutes: eta.etaMinutes,
      delivery_address: user.address,
      user_budget: user.budget,
      budget_policy: "advisory" as const,
      over_budget: fees.total_amount > user.budget,
      budget_warning:
        fees.total_amount > user.budget
          ? `Order total ₹${fees.total_amount} exceeds your advisory budget of ₹${user.budget}.`
          : null,
      cross_contamination_verified:
        user.allergens.length === 0 ? true : allVerifiedForAllergens,
      allergy_warnings: allergyWarnings,
      requires_high_value_confirm: needsHighValue,
      high_value_notice: needsHighValue
        ? `Order total ₹${fees.total_amount} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Confirm the quote via confirm_order_quote and record separate high-value approval via approve_high_value_quote before placing this order.`
        : null,
    };
  });
}

export async function confirmOrderQuote(
  user: SafeUser,
  confirmationId: string,
  expectedTotal: number
) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [quote] = await tx
      .select()
      .from(orderPreviews)
      .where(
        and(
          eq(orderPreviews.id, confirmationId.trim()),
          eq(orderPreviews.userId, user.id)
        )
      )
      .for("update")
      .limit(1);

    if (!quote) {
      throw new CommerceError(
        "INVALID_CONFIRMATION_ID",
        "Quote confirmation ID is invalid or belongs to another user.",
        404
      );
    }
    if (quote.used) {
      throw new CommerceError(
        "CONFIRMATION_ALREADY_USED",
        "This quote has already been used.",
        400
      );
    }
    if (quote.expiresAt.getTime() <= Date.now()) {
      throw new CommerceError(
        "CONFIRMATION_EXPIRED",
        "This quote has expired. Call preview_order again.",
        400
      );
    }
    if (
      quote.deliveryAddress.trim().toLowerCase() !==
      user.address.trim().toLowerCase()
    ) {
      throw new CommerceError(
        "ADDRESS_CHANGED",
        "Delivery address changed after preview_order. Call preview_order again.",
        400
      );
    }
    if (quote.totalAmount !== Math.round(expectedTotal)) {
      throw new CommerceError(
        "QUOTE_AMOUNT_MISMATCH",
        `Expected total ₹${expectedTotal} does not match quote payable total ₹${quote.totalAmount}.`,
        400,
        { quote_total: quote.totalAmount }
      );
    }

    const live = await computeLockedCartSnapshot(tx, user);
    if (live.cartHash !== quote.cartHash) {
      throw new CommerceError(
        "CART_CHANGED",
        "Cart, pricing, address, or profile safety settings changed since preview_order. Call preview_order again.",
        400
      );
    }

    const confirmedAt = new Date();
    await tx
      .update(orderPreviews)
      .set({ userConfirmedAt: quote.userConfirmedAt ?? confirmedAt })
      .where(eq(orderPreviews.id, quote.id));

    return {
      confirmation_id: quote.id,
      confirmed_amount: quote.totalAmount,
      confirmed_at: (quote.userConfirmedAt ?? confirmedAt).toISOString(),
      requires_high_value_confirm: quote.requiresHighValueConfirm,
    };
  });
}

export async function approveHighValueQuote(
  user: SafeUser,
  confirmationId: string,
  expectedTotal: number
) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [quote] = await tx
      .select()
      .from(orderPreviews)
      .where(
        and(
          eq(orderPreviews.id, confirmationId.trim()),
          eq(orderPreviews.userId, user.id)
        )
      )
      .for("update")
      .limit(1);

    if (!quote) {
      throw new CommerceError(
        "INVALID_CONFIRMATION_ID",
        "Quote confirmation ID is invalid or belongs to another user.",
        404
      );
    }
    if (quote.used) {
      throw new CommerceError(
        "CONFIRMATION_ALREADY_USED",
        "This quote has already been used.",
        400
      );
    }
    if (quote.expiresAt.getTime() <= Date.now()) {
      throw new CommerceError(
        "CONFIRMATION_EXPIRED",
        "This quote has expired. Call preview_order again.",
        400
      );
    }
    if (
      quote.deliveryAddress.trim().toLowerCase() !==
      user.address.trim().toLowerCase()
    ) {
      throw new CommerceError(
        "ADDRESS_CHANGED",
        "Delivery address changed after preview_order. Call preview_order again.",
        400
      );
    }
    if (quote.totalAmount <= HIGH_VALUE_THRESHOLD_INR) {
      throw new CommerceError(
        "HIGH_VALUE_NOT_REQUIRED",
        `Quote total ₹${quote.totalAmount} does not exceed ₹${HIGH_VALUE_THRESHOLD_INR}.`,
        400
      );
    }
    if (!quote.userConfirmedAt) {
      throw new CommerceError(
        "QUOTE_CONFIRMATION_REQUIRED",
        "Explicit post-preview confirmation via confirm_order_quote is required before high-value approval.",
        400,
        { confirmation_id: quote.id }
      );
    }
    if (quote.totalAmount !== Math.round(expectedTotal)) {
      throw new CommerceError(
        "QUOTE_AMOUNT_MISMATCH",
        `Expected total ₹${expectedTotal} does not match quote payable total ₹${quote.totalAmount}.`,
        400,
        { quote_total: quote.totalAmount }
      );
    }

    const live = await computeLockedCartSnapshot(tx, user);
    if (live.cartHash !== quote.cartHash) {
      throw new CommerceError(
        "CART_CHANGED",
        "Cart, pricing, address, or profile safety settings changed since preview_order. Call preview_order again.",
        400
      );
    }

    const approvedAt = new Date();
    await tx
      .update(orderPreviews)
      .set({
        highValueApprovedAt: approvedAt,
        highValueApprovedAmount: quote.totalAmount,
      })
      .where(eq(orderPreviews.id, quote.id));

    return {
      confirmation_id: quote.id,
      approved_amount: quote.totalAmount,
      approved_at: approvedAt.toISOString(),
    };
  });
}

export async function placeOrder(
  user: SafeUser,
  input: {
    confirmation_id: string;
    high_value_confirmed?: boolean;
    require_user_consent?: boolean;
  }
) {
  const confId = input.confirmation_id?.trim();
  if (!confId) {
    throw new CommerceError(
      "CONFIRMATION_REQUIRED",
      "A valid confirmation_id from preview_order is required before placing an order.",
      400
    );
  }

  const db = getDb();
  const orderId = `ORD-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const placedAt = new Date();

  const created = await db.transaction(async (tx) => {
    // Serialize against concurrent cart updates for this user.
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, user.id))
      .for("update")
      .limit(1);

    // Atomically claim the quote first so concurrent checkouts cannot both pass.
    const claimedQuotes = await tx
      .update(orderPreviews)
      .set({ used: true })
      .where(
        and(
          eq(orderPreviews.id, confId),
          eq(orderPreviews.userId, user.id),
          eq(orderPreviews.used, false)
        )
      )
      .returning();

    const preview = claimedQuotes[0];
    if (!preview) {
      throw new CommerceError(
        "INVALID_OR_USED_CONFIRMATION_ID",
        "Confirmation ID is invalid, already used, or belongs to another user. Call preview_order first.",
        400
      );
    }

    if (preview.expiresAt.getTime() <= Date.now()) {
      throw new CommerceError(
        "CONFIRMATION_EXPIRED",
        "This confirmation_id has expired. Call preview_order again.",
        400
      );
    }

    if (
      preview.deliveryAddress.trim().toLowerCase() !==
      user.address.trim().toLowerCase()
    ) {
      throw new CommerceError(
        "ADDRESS_CHANGED",
        "Delivery address changed after quote preview. Call preview_order again to re-verify ETA and address.",
        400
      );
    }

    if (
      !preview.userConfirmedAt ||
      preview.userConfirmedAt.getTime() < preview.createdAt.getTime()
    ) {
      throw new CommerceError(
        "USER_CONSENT_REQUIRED",
        "Explicit post-preview confirmation (confirm_order_quote) is required before placing this order.",
        400,
        { confirmation_id: preview.id, total_amount: preview.totalAmount }
      );
    }

    if (
      preview.requiresHighValueConfirm &&
      (!preview.highValueApprovedAt ||
        preview.highValueApprovedAmount !== preview.totalAmount)
    ) {
      throw new CommerceError(
        "HIGH_VALUE_APPROVAL_REQUIRED",
        `Order total ₹${preview.totalAmount} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Server-verified approval via approve_high_value_quote matching ₹${preview.totalAmount} is required before placing this order.`,
        400,
        {
          confirmation_id: preview.id,
          total_amount: preview.totalAmount,
          threshold: HIGH_VALUE_THRESHOLD_INR,
        }
      );
    }

    // Re-read & lock cart rows inside the same transaction.
    const {
      rest,
      items: liveItems,
      fees,
      cartHash: liveHash,
    } = await computeLockedCartSnapshot(tx, user);
    if (liveHash !== preview.cartHash) {
      throw new CommerceError(
        "CART_CHANGED",
        "Cart, pricing, address, or profile safety settings changed since preview_order was called. Call preview_order again.",
        400
      );
    }

    await tx.insert(orders).values({
      id: orderId,
      userId: user.id,
      restaurantId: rest.id,
      restaurantName: rest.name,
      deliveryAddress: preview.deliveryAddress,
      subtotalAmount: fees.subtotal_amount,
      deliveryFee: fees.delivery_fee,
      platformFee: fees.platform_fee,
      gstAmount: fees.gst_amount,
      discountAmount: fees.discount_amount,
      totalAmount: fees.total_amount,
      etaMinutes: preview.etaMinutes,
      status: "PLACED",
      confirmationId: preview.id,
      placedAt,
    });

    await tx.insert(orderItems).values(
      liveItems.map((item) => ({
        id: crypto.randomUUID(),
        orderId,
        dishId: item.dish_id,
        dishName: item.name,
        unitPrice: item.unit_price,
        quantity: item.quantity,
      }))
    );

    await tx.delete(cartItems).where(eq(cartItems.userId, user.id));

    return {
      order_id: orderId,
      status: "PLACED" as OrderStatus,
      restaurant: {
        id: rest.id,
        name: rest.name,
        city: rest.city,
        is_open: rest.isOpen,
      },
      items: liveItems,
      ...fees,
      eta_minutes: preview.etaMinutes,
      delivery_address: preview.deliveryAddress,
      placed_at: placedAt.toISOString(),
    };
  });

  return created;
}

const LIFECYCLE_STAGES: { status: OrderStatus; afterSeconds: number }[] = [
  { status: "PLACED", afterSeconds: 0 },
  { status: "ACCEPTED", afterSeconds: 8 },
  { status: "PREPARING", afterSeconds: 20 },
  { status: "OUT_FOR_DELIVERY", afterSeconds: 40 },
  { status: "DELIVERED", afterSeconds: 70 },
];

export function computeSimulatedStatus(
  currentStatus: OrderStatus,
  placedAt: Date,
  now = new Date()
): OrderStatus {
  if (currentStatus === "CANCELLED" || currentStatus === "DELIVERED") {
    return currentStatus;
  }
  const elapsedSeconds = Math.max(
    0,
    (now.getTime() - placedAt.getTime()) / 1000
  );
  let next: OrderStatus = "PLACED";
  for (const stage of LIFECYCLE_STAGES) {
    if (elapsedSeconds >= stage.afterSeconds) {
      next = stage.status;
    }
  }
  const currentIdx = LIFECYCLE_STAGES.findIndex(
    (s) => s.status === currentStatus
  );
  const nextIdx = LIFECYCLE_STAGES.findIndex((s) => s.status === next);
  return nextIdx > currentIdx ? next : currentStatus;
}

export async function trackOrder(user: SafeUser, orderId?: string) {
  const db = getDb();
  let orderRow;

  if (orderId) {
    const [found] = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId.trim()), eq(orders.userId, user.id)))
      .limit(1);
    orderRow = found;
  } else {
    const [latest] = await db
      .select()
      .from(orders)
      .where(eq(orders.userId, user.id))
      .orderBy(desc(orders.placedAt))
      .limit(1);
    orderRow = latest;
  }

  if (!orderRow) {
    throw new CommerceError(
      "ORDER_NOT_FOUND",
      orderId
        ? `Order "${orderId}" was not found.`
        : "No orders found for this user.",
      404
    );
  }

  const simulatedStatus = computeSimulatedStatus(
    orderRow.status,
    orderRow.placedAt
  );
  if (simulatedStatus !== orderRow.status) {
    await db
      .update(orders)
      .set({ status: simulatedStatus })
      .where(
        and(
          eq(orders.id, orderRow.id),
          sql`${orders.status} NOT IN ('DELIVERED', 'CANCELLED')`
        )
      );
  }

  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderRow.id));

  const [ratingRow] = await db
    .select()
    .from(orderRatings)
    .where(eq(orderRatings.orderId, orderRow.id))
    .limit(1);

  const currentIdx = LIFECYCLE_STAGES.findIndex(
    (s) => s.status === simulatedStatus
  );

  return {
    order_id: orderRow.id,
    status: simulatedStatus,
    simulated_tracking: true,
    tracking_note: "Simulated kitchen & courier demo timeline",
    restaurant_id: orderRow.restaurantId,
    restaurant_name: orderRow.restaurantName,
    delivery_address: orderRow.deliveryAddress,
    subtotal_amount: orderRow.subtotalAmount,
    delivery_fee: orderRow.deliveryFee,
    platform_fee: orderRow.platformFee,
    gst_amount: orderRow.gstAmount,
    discount_amount: orderRow.discountAmount,
    total_amount: orderRow.totalAmount,
    eta_minutes: simulatedStatus === "DELIVERED" ? 0 : orderRow.etaMinutes,
    placed_at: orderRow.placedAt.toISOString(),
    cancelled_at: orderRow.cancelledAt?.toISOString() ?? null,
    rating: ratingRow
      ? {
          food_rating: ratingRow.foodRating,
          delivery_rating: ratingRow.deliveryRating,
          review_text: ratingRow.reviewText,
          created_at: ratingRow.createdAt.toISOString(),
        }
      : null,
    items: items.map((i) => ({
      dish_id: i.dishId,
      name: i.dishName,
      unit_price: i.unitPrice,
      quantity: i.quantity,
    })),
    timeline: LIFECYCLE_STAGES.map((stage, idx) => ({
      status: stage.status,
      completed: simulatedStatus !== "CANCELLED" && idx <= currentIdx,
    })),
  };
}

export async function cancelOrder(user: SafeUser, orderId: string) {
  const db = getDb();
  return db.transaction(async (tx) => {
    const [orderRow] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId.trim()), eq(orders.userId, user.id)))
      .for("update")
      .limit(1);

    if (!orderRow) {
      throw new CommerceError(
        "ORDER_NOT_FOUND",
        `Order "${orderId}" was not found.`,
        404
      );
    }

    const liveStatus = computeSimulatedStatus(
      orderRow.status,
      orderRow.placedAt
    );
    if (liveStatus === "DELIVERED") {
      throw new CommerceError(
        "ORDER_ALREADY_DELIVERED",
        "Delivered orders cannot be cancelled.",
        400
      );
    }
    if (liveStatus === "CANCELLED") {
      throw new CommerceError(
        "ORDER_ALREADY_CANCELLED",
        "This order is already cancelled.",
        400
      );
    }

    const cancelledAt = new Date();
    const updated = await tx
      .update(orders)
      .set({ status: "CANCELLED", cancelledAt })
      .where(
        and(
          eq(orders.id, orderRow.id),
          eq(orders.userId, user.id),
          sql`${orders.status} NOT IN ('DELIVERED', 'CANCELLED')`
        )
      )
      .returning();

    if (updated.length === 0) {
      throw new CommerceError(
        "ORDER_CANNOT_BE_CANCELLED",
        "Order status changed concurrently and can no longer be cancelled.",
        409
      );
    }

    return {
      order_id: orderRow.id,
      status: "CANCELLED" as OrderStatus,
      restaurant_name: orderRow.restaurantName,
      total_amount: orderRow.totalAmount,
      cancelled_at: cancelledAt.toISOString(),
    };
  });
}

export async function listUserOrders(user: SafeUser) {
  const db = getDb();
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt))
    .limit(10);

  const orderIds = rows.map((r) => r.id);
  const ratingRows =
    orderIds.length > 0
      ? await db
          .select()
          .from(orderRatings)
          .where(inArray(orderRatings.orderId, orderIds))
      : [];
  const ratingsByOrderId = new Map(ratingRows.map((r) => [r.orderId, r]));

  const results = [];
  for (const row of rows) {
    const liveStatus = computeSimulatedStatus(row.status, row.placedAt);
    if (liveStatus !== row.status) {
      await db
        .update(orders)
        .set({ status: liveStatus })
        .where(
          and(
            eq(orders.id, row.id),
            sql`${orders.status} NOT IN ('DELIVERED', 'CANCELLED')`
          )
        );
    }
    const items = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, row.id));
    const ratingRow = ratingsByOrderId.get(row.id);
    results.push({
      order_id: row.id,
      status: liveStatus,
      restaurant_id: row.restaurantId,
      restaurant_name: row.restaurantName,
      subtotal_amount: row.subtotalAmount,
      delivery_fee: row.deliveryFee,
      platform_fee: row.platformFee,
      gst_amount: row.gstAmount,
      discount_amount: row.discountAmount,
      total_amount: row.totalAmount,
      eta_minutes: liveStatus === "DELIVERED" ? 0 : row.etaMinutes,
      placed_at: row.placedAt.toISOString(),
      rating: ratingRow
        ? {
            food_rating: ratingRow.foodRating,
            delivery_rating: ratingRow.deliveryRating,
            review_text: ratingRow.reviewText,
            created_at: ratingRow.createdAt.toISOString(),
          }
        : null,
      items: items.map((i) => ({
        dish_id: i.dishId,
        name: i.dishName,
        quantity: i.quantity,
        unit_price: i.unitPrice,
      })),
    });
  }
  return results;
}

export async function getUserPreferenceMemory(userId: string) {
  const db = getDb();
  const pastOrders = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt))
    .limit(15);

  const nonCancelled = pastOrders.filter((o) => o.status !== "CANCELLED");
  if (nonCancelled.length === 0) {
    return {
      past_order_count: 0,
      favorite_restaurants: [] as string[],
      usual_dishes: [] as { restaurant: string; dish: string; count: number }[],
    };
  }

  const restCounts = new Map<string, number>();
  for (const o of nonCancelled) {
    restCounts.set(o.restaurantName, (restCounts.get(o.restaurantName) ?? 0) + 1);
  }

  const orderIds = nonCancelled.map((o) => o.id);
  const items = await db
    .select()
    .from(orderItems)
    .where(inArray(orderItems.orderId, orderIds));

  const orderRestMap = new Map(
    nonCancelled.map((o) => [o.id, o.restaurantName])
  );
  const dishFreq = new Map<
    string,
    { restaurant: string; dish: string; count: number }
  >();

  for (const item of items) {
    const restName = orderRestMap.get(item.orderId) ?? "";
    const key = `${restName}::${item.dishName}`;
    const prev = dishFreq.get(key);
    dishFreq.set(key, {
      restaurant: restName,
      dish: item.dishName,
      count: (prev?.count ?? 0) + item.quantity,
    });
  }

  return {
    past_order_count: nonCancelled.length,
    favorite_restaurants: [...restCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name]) => name),
    usual_dishes: [...dishFreq.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
  };
}

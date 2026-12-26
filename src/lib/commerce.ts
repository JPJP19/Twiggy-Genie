import crypto from "crypto";
import { and, desc, eq, gte, ilike, inArray, lte, notInArray, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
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
        food_safety: buildFoodSafetyProfile(d, user.allergens),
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

    const safety = buildFoodSafetyProfile(d, user.allergens);
    const hasDeclaredAllergens = user.allergens.length > 0;
    const isVerifiedSafe = hasDeclaredAllergens
      ? safety.verification_status === "VERIFIED"
      : true;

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
      safe_for_user: isVerifiedSafe,
      declared_allergens_clear: true,
      allergen_verification_status: safety.verification_status,
      blocked_reasons: [] as string[],
      food_safety: safety,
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
      food_safety: buildFoodSafetyProfile(d, user.allergens),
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

export interface AddToCartInput {
  dish_id: string;
  quantity?: number;
  mode?: "add" | "set";
  replace_dish_id?: string;
  clear_existing?: boolean;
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

    const allergenConflicts = findAllergenConflicts(
      user.allergens,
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

    const existing = await tx
      .select()
      .from(cartItems)
      .where(eq(cartItems.userId, user.id))
      .for("update");

    const otherRestaurant = existing.find(
      (item) => item.restaurantId !== restaurant.id
    );
    if (otherRestaurant) {
      throw new CommerceError(
        "MIXED_RESTAURANT_CART",
        "Your cart contains items from another restaurant. Pass clear_existing=true to start a fresh cart from this restaurant.",
        400,
        { existing_restaurant_id: otherRestaurant.restaurantId }
      );
    }

    const existingDishItem = existing.find((item) => item.dishId === dish.id);
    const nextQty =
      mode === "set"
        ? quantity
        : (existingDishItem?.quantity ?? 0) + quantity;

    if (nextQty > 50) {
      throw new CommerceError(
        "INVALID_QUANTITY",
        "Maximum quantity per dish is 50.",
        400
      );
    }

    if (existingDishItem) {
      await tx
        .update(cartItems)
        .set({ quantity: nextQty, updatedAt: new Date() })
        .where(eq(cartItems.id, existingDishItem.id));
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
  await db.delete(cartItems).where(eq(cartItems.userId, user.id));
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
      requires_high_value_confirm: false,
    };
  }

  const rest = rows[0].restaurant;
  let subtotal = 0;
  let itemCount = 0;
  let maxPrep = 0;

  const items: QuoteItemSnapshot[] = rows.map(({ cartItem, dish }) => {
    const lineTotal = dish.price * cartItem.quantity;
    subtotal += lineTotal;
    itemCount += cartItem.quantity;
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
    requires_high_value_confirm: requiresHighValueConfirmation(
      fees.total_amount
    ),
  };
}

function computeCartHash(
  items: { dish_id: string; quantity: number }[],
  totalAmount: number,
  deliveryAddress: string
): string {
  const canonical = items
    .map((i) => `${i.dish_id}:${i.quantity}`)
    .sort()
    .join("|");
  return crypto
    .createHash("sha256")
    .update(`${canonical}#${totalAmount}#${deliveryAddress.trim().toLowerCase()}`)
    .digest("hex");
}

async function assertCartSafeForCheckout(user: SafeUser) {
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
    throw new CommerceError("EMPTY_CART", "Your cart is empty.", 400);
  }

    for (const { dish, restaurant } of rows) {
    assertRestaurantAcceptingOrders(restaurant);
    const conflicts = findAllergenConflicts(
      user.allergens,
      dish.allergens,
      dish.mayContainAllergens,
      dish.sharedEquipment,
      dish.name,
      dish.ingredientList
    );
    if (conflicts.length > 0) {
      throw new CommerceError(
        "ALLERGEN_CONFLICT",
        `Cart item "${dish.name}" contains or may contain allergen(s): ${conflicts.join(", ")}.`,
        400
      );
    }
    if (!isDietCompatible(user.diet, dish)) {
      throw new CommerceError(
        "DIET_VIOLATION",
        `Cart item "${dish.name}" violates your ${user.diet} diet.`,
        400
      );
    }
  }
}

export async function previewOrder(user: SafeUser) {
  await assertCartSafeForCheckout(user);
  const cart = await viewCart(user);
  if (!cart.restaurant) {
    throw new CommerceError("EMPTY_CART", "Your cart is empty.", 400);
  }

  const db = getDb();
  const confirmationId = `conf_${crypto.randomBytes(12).toString("hex")}`;
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  const cartHash = computeCartHash(
    cart.items,
    cart.total_amount,
    user.address
  );
  const needsHighValue = requiresHighValueConfirmation(cart.total_amount);

  await db.insert(orderPreviews).values({
    id: confirmationId,
    userId: user.id,
    restaurantId: cart.restaurant.id,
    restaurantName: cart.restaurant.name,
    itemsSnapshot: cart.items,
    deliveryAddress: user.address,
    cartHash,
    subtotalAmount: cart.subtotal_amount,
    deliveryFee: cart.delivery_fee,
    platformFee: cart.platform_fee,
    gstAmount: cart.gst_amount,
    discountAmount: cart.discount_amount,
    totalAmount: cart.total_amount,
    etaMinutes: cart.eta_minutes,
    requiresHighValueConfirm: needsHighValue,
    expiresAt,
  });

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    restaurant: cart.restaurant,
    items: cart.items,
    subtotal_amount: cart.subtotal_amount,
    delivery_fee: cart.delivery_fee,
    platform_fee: cart.platform_fee,
    gst_amount: cart.gst_amount,
    discount_amount: cart.discount_amount,
    total_amount: cart.total_amount,
    eta_minutes: cart.eta_minutes,
    delivery_address: user.address,
    user_budget: user.budget,
    budget_policy: "advisory" as const,
    over_budget: cart.over_budget,
    budget_warning: cart.budget_warning,
    requires_high_value_confirm: needsHighValue,
    high_value_notice: needsHighValue
      ? `Order total ₹${cart.total_amount} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Server-verified approval (approve_high_value_quote) is required before placing this order.`
      : null,
  };
}

export async function approveHighValueQuote(
  user: SafeUser,
  confirmationId: string,
  expectedTotal: number
) {
  const db = getDb();
  const [quote] = await db
    .select()
    .from(orderPreviews)
    .where(
      and(
        eq(orderPreviews.id, confirmationId.trim()),
        eq(orderPreviews.userId, user.id)
      )
    )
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
  if (quote.totalAmount <= HIGH_VALUE_THRESHOLD_INR) {
    throw new CommerceError(
      "HIGH_VALUE_NOT_REQUIRED",
      `Quote total ₹${quote.totalAmount} does not exceed ₹${HIGH_VALUE_THRESHOLD_INR}.`,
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

  const approvedAt = new Date();
  await db
    .update(orderPreviews)
    .set({
      highValueApprovedAt: approvedAt,
      highValueApprovedAmount: quote.totalAmount,
      userConfirmedAt: quote.userConfirmedAt ?? approvedAt,
    })
    .where(eq(orderPreviews.id, quote.id));

  return {
    confirmation_id: quote.id,
    approved_amount: quote.totalAmount,
    approved_at: approvedAt.toISOString(),
  };
}

export async function recordOrderQuoteConsent(
  userId: string,
  confirmationId: string
): Promise<void> {
  const db = getDb();
  await db
    .update(orderPreviews)
    .set({ userConfirmedAt: new Date() })
    .where(
      and(
        eq(orderPreviews.id, confirmationId.trim()),
        eq(orderPreviews.userId, userId),
        eq(orderPreviews.used, false)
      )
    );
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
      input.require_user_consent &&
      (!preview.userConfirmedAt ||
        preview.userConfirmedAt.getTime() < preview.createdAt.getTime())
    ) {
      throw new CommerceError(
        "USER_CONSENT_REQUIRED",
        "Explicit user approval received after preview_order is required before placing this order.",
        400,
        { confirmation_id: preview.id }
      );
    }

    if (preview.requiresHighValueConfirm && !preview.highValueApprovedAt) {
      throw new CommerceError(
        "HIGH_VALUE_APPROVAL_REQUIRED",
        `Order total ₹${preview.totalAmount} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Server-verified consent is required via approve_high_value_quote before placing this order.`,
        400,
        {
          confirmation_id: preview.id,
          total_amount: preview.totalAmount,
          threshold: HIGH_VALUE_THRESHOLD_INR,
        }
      );
    }

    // Re-read & lock cart rows inside the same transaction.
    const cartRows = await tx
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

    if (cartRows.length === 0) {
      throw new CommerceError("EMPTY_CART", "Your cart is empty.", 400);
    }

    let subtotal = 0;
    const liveItems: QuoteItemSnapshot[] = [];
    for (const { cartItem, dish, restaurant } of cartRows) {
      assertRestaurantAcceptingOrders(restaurant);
      const conflicts = findAllergenConflicts(
        user.allergens,
        dish.allergens,
        dish.mayContainAllergens,
        dish.sharedEquipment,
        dish.name,
        dish.ingredientList
      );
      if (conflicts.length > 0) {
        throw new CommerceError(
          "ALLERGEN_CONFLICT",
          `Cart item "${dish.name}" contains or may contain allergen(s): ${conflicts.join(", ")}.`,
          400
        );
      }
      if (!isDietCompatible(user.diet, dish)) {
        throw new CommerceError(
          "DIET_VIOLATION",
          `Cart item "${dish.name}" violates your ${user.diet} diet.`,
          400
        );
      }
      const lineTotal = dish.price * cartItem.quantity;
      subtotal += lineTotal;
      liveItems.push({
        dish_id: dish.id,
        name: dish.name,
        veg_type: dish.vegType,
        jain_friendly: dish.jainFriendly,
        spice_level: dish.spiceLevel,
        allergens: dish.allergens,
        unit_price: dish.price,
        quantity: cartItem.quantity,
        line_total: lineTotal,
      });
    }

    const fees = calculateOrderFees(subtotal);
    const liveHash = computeCartHash(
      liveItems,
      fees.total_amount,
      user.address
    );
    if (liveHash !== preview.cartHash) {
      throw new CommerceError(
        "CART_CHANGED",
        "Cart changed since preview_order was called. Call preview_order again.",
        400
      );
    }

    const rest = cartRows[0].restaurant;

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

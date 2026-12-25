import crypto from "crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import {
  cartItems,
  dishes,
  orderItems,
  orderPreviews,
  orders,
  restaurants,
  type OrderStatus,
} from "@/db/schema";
import type { SafeUser } from "./auth";
import { calculateEtaMinutes } from "./geo";
import {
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

export interface SearchRestaurantsInput {
  query?: string;
  city?: string;
  cuisine?: string;
  veg_only?: boolean;
  jain_only?: boolean;
  max_price?: number;
  price_band?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  spice_level?: number;
  max_spice?: number;
  open_only?: boolean;
  limit?: number;
}

export async function searchRestaurants(
  user: SafeUser,
  input: SearchRestaurantsInput
) {
  const db = getDb();
  const targetCity = (input.city || user.city).trim().toLowerCase();

  const allRestaurants = await db.select().from(restaurants);
  const cityRestaurants = allRestaurants.filter(
    (r) => r.city.toLowerCase() === targetCity
  );

  let filteredRestaurants = cityRestaurants;
  if (input.cuisine) {
    const c = input.cuisine.trim().toLowerCase();
    filteredRestaurants = filteredRestaurants.filter((r) =>
      r.cuisine.toLowerCase().includes(c)
    );
  }
  if (typeof input.min_rating === "number") {
    filteredRestaurants = filteredRestaurants.filter(
      (r) => r.rating >= input.min_rating!
    );
  }
  if (typeof input.price_band === "number") {
    filteredRestaurants = filteredRestaurants.filter(
      (r) => r.priceBand <= input.price_band!
    );
  }
  if (input.open_only) {
    filteredRestaurants = filteredRestaurants.filter((r) => r.isOpen);
  }

  const restaurantIds = filteredRestaurants.map((r) => r.id);
  if (restaurantIds.length === 0) {
    return {
      city: input.city || user.city,
      count: 0,
      restaurants: [],
    };
  }

  const allDishes = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.restaurantId, restaurantIds));

  const dishesByRestaurant = new Map<string, (typeof allDishes)[number][]>();
  for (const d of allDishes) {
    const list = dishesByRestaurant.get(d.restaurantId) ?? [];
    list.push(d);
    dishesByRestaurant.set(d.restaurantId, list);
  }

  const queryTerm = input.query?.trim().toLowerCase() ?? "";
  const queryTokens = queryTerm
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  const results = [];

  for (const r of filteredRestaurants) {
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
      if (!isDietCompatible(user.diet, d)) continue;
      if (input.veg_only && d.vegType !== "veg") continue;
      if (input.jain_only && !d.jainFriendly) continue;
      if (findAllergenConflicts(user.allergens, d.allergens).length > 0) {
        continue;
      }
      if (typeof input.max_price === "number" && d.price > input.max_price) {
        continue;
      }
      if (
        typeof input.spice_level === "number" &&
        d.spiceLevel < input.spice_level
      ) {
        continue;
      }
      if (
        typeof input.max_spice === "number" &&
        d.spiceLevel > input.max_spice
      ) {
        continue;
      }

      const eta = calculateEtaMinutes(
        d.prepMinutes,
        user.lat,
        user.lng,
        r.lat,
        r.lng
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
      });
    }

    if (queryTerm && !restMatchesQuery && safeMatchingDishes.length === 0) {
      continue;
    }

    const baseEta = calculateEtaMinutes(15, user.lat, user.lng, r.lat, r.lng);
    safeMatchingDishes.sort((a, b) => b.rating - a.rating || a.price - b.price);

    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: cleanText,
      rating: r.rating,
      open_hours: r.openHours,
      is_open: r.isOpen,
      price_band: r.priceBand,
      distance_km: baseEta.distanceKm,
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

  const limit = Math.min(Math.max(input.limit ?? 10, 1), 30);
  const sliced = results.slice(0, limit);

  return {
    city: input.city || user.city,
    count: sliced.length,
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

  const all = await db.select().from(restaurants);
  const lower = trimmed.toLowerCase();
  const byName = all.find((r) => r.name.toLowerCase() === lower);
  if (byName) return byName;

  const partial = all.find((r) => r.name.toLowerCase().includes(lower));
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
    include_unsafe?: boolean;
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
  const rawDishes = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, restaurant.id));

  const query = options?.query?.trim().toLowerCase();

  const items = [];
  let filteredOutForSafety = 0;
  const unsafeMatches: { id: string; name: string; reasons: string[] }[] = [];

  for (const d of rawDishes) {
    if (query && !d.name.toLowerCase().includes(query)) continue;
    if (
      typeof options?.max_price === "number" &&
      d.price > options.max_price
    ) {
      continue;
    }
    if (
      typeof options?.max_spice === "number" &&
      d.spiceLevel > options.max_spice
    ) {
      continue;
    }
    if (
      typeof options?.min_spice === "number" &&
      d.spiceLevel < options.min_spice
    ) {
      continue;
    }

    const dietOk = isDietCompatible(user.diet, d);
    const allergenConflicts = findAllergenConflicts(user.allergens, d.allergens);
    const safe = dietOk && allergenConflicts.length === 0;

    const reasons: string[] = [];
    if (!dietOk) {
      reasons.push(`Incompatible with ${user.diet} diet`);
    }
    if (allergenConflicts.length > 0) {
      reasons.push(`Contains allergen(s): ${allergenConflicts.join(", ")}`);
    }

    if (!safe) {
      filteredOutForSafety++;
      unsafeMatches.push({ id: d.id, name: d.name, reasons });
      if (!options?.include_unsafe) {
        continue;
      }
    }

    const eta = calculateEtaMinutes(
      d.prepMinutes,
      user.lat,
      user.lng,
      restaurant.lat,
      restaurant.lng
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
      safe_for_user: safe,
      blocked_reasons: reasons,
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
      is_open: restaurant.isOpen,
    },
    dishes: items,
    filtered_out_for_safety: filteredOutForSafety,
    unsafe_matches: unsafeMatches.slice(0, 5),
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
    await db
      .delete(cartItems)
      .where(
        and(eq(cartItems.userId, user.id), eq(cartItems.dishId, input.dish_id))
      );
    return viewCart(user);
  }

  if (quantity === 0) {
    throw new CommerceError(
      "INVALID_QUANTITY",
      "Quantity must be at least 1 when adding to cart.",
      400
    );
  }

  const [dish] = await db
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

  if (!restaurant.isOpen) {
    throw new CommerceError(
      "RESTAURANT_CLOSED",
      `${restaurant.name} is currently closed and cannot take orders.`,
      400,
      { restaurant_id: restaurant.id }
    );
  }

  const allergenConflicts = findAllergenConflicts(user.allergens, dish.allergens);
  if (allergenConflicts.length > 0) {
    throw new CommerceError(
      "ALLERGEN_CONFLICT",
      `Blocked "${dish.name}" because it contains user allergen(s): ${allergenConflicts.join(", ")}.`,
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

  if (input.clear_existing) {
    await db.delete(cartItems).where(eq(cartItems.userId, user.id));
  } else if (input.replace_dish_id) {
    await db
      .delete(cartItems)
      .where(
        and(
          eq(cartItems.userId, user.id),
          eq(cartItems.dishId, input.replace_dish_id)
        )
      );
  }

  const existing = await db
    .select()
    .from(cartItems)
    .where(eq(cartItems.userId, user.id));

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
    await db
      .update(cartItems)
      .set({ quantity: nextQty, updatedAt: new Date() })
      .where(eq(cartItems.id, existingDishItem.id));
  } else {
    await db.insert(cartItems).values({
      id: crypto.randomUUID(),
      userId: user.id,
      restaurantId: restaurant.id,
      dishId: dish.id,
      quantity: nextQty,
    });
  }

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
      total_amount: 0,
      eta_minutes: 0,
      user_budget: user.budget,
      over_budget: false,
      requires_high_value_confirm: false,
    };
  }

  const rest = rows[0].restaurant;
  let totalAmount = 0;
  let itemCount = 0;
  let maxPrep = 0;

  const items = rows.map(({ cartItem, dish }) => {
    const lineTotal = dish.price * cartItem.quantity;
    totalAmount += lineTotal;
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
    total_amount: totalAmount,
    eta_minutes: eta.etaMinutes,
    user_budget: user.budget,
    over_budget: totalAmount > user.budget,
    requires_high_value_confirm: requiresHighValueConfirmation(totalAmount),
  };
}

function computeCartHash(
  items: { dish_id: string; quantity: number }[],
  totalAmount: number
): string {
  const canonical = items
    .map((i) => `${i.dish_id}:${i.quantity}`)
    .sort()
    .join("|");
  return crypto
    .createHash("sha256")
    .update(`${canonical}#${totalAmount}`)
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
    if (!restaurant.isOpen) {
      throw new CommerceError(
        "RESTAURANT_CLOSED",
        `${restaurant.name} is currently closed and cannot take orders.`,
        400
      );
    }
    const conflicts = findAllergenConflicts(user.allergens, dish.allergens);
    if (conflicts.length > 0) {
      throw new CommerceError(
        "ALLERGEN_CONFLICT",
        `Cart item "${dish.name}" contains allergen(s): ${conflicts.join(", ")}.`,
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

  const db = getDb();
  const confirmationId = `conf_${crypto.randomBytes(12).toString("hex")}`;
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  const cartHash = computeCartHash(cart.items, cart.total_amount);
  const needsHighValue = requiresHighValueConfirmation(cart.total_amount);

  await db.insert(orderPreviews).values({
    id: confirmationId,
    userId: user.id,
    cartHash,
    totalAmount: cart.total_amount,
    requiresHighValueConfirm: needsHighValue,
    expiresAt,
  });

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    restaurant: cart.restaurant,
    items: cart.items,
    total_amount: cart.total_amount,
    eta_minutes: cart.eta_minutes,
    delivery_address: user.address,
    requires_high_value_confirm: needsHighValue,
    high_value_notice: needsHighValue
      ? `Order total ₹${cart.total_amount} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Explicit second confirmation (high_value_confirmed=true) is required to place this order.`
      : null,
  };
}

export async function placeOrder(
  user: SafeUser,
  input: {
    confirmation_id: string;
    high_value_confirmed?: boolean;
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
  const [preview] = await db
    .select()
    .from(orderPreviews)
    .where(
      and(eq(orderPreviews.id, confId), eq(orderPreviews.userId, user.id))
    )
    .limit(1);

  if (!preview) {
    throw new CommerceError(
      "INVALID_CONFIRMATION_ID",
      "Confirmation ID is invalid or does not belong to this user. Call preview_order first.",
      400
    );
  }
  if (preview.used) {
    throw new CommerceError(
      "CONFIRMATION_ALREADY_USED",
      "This confirmation_id has already been used. Call preview_order for a new preview.",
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

  await assertCartSafeForCheckout(user);
  const cart = await viewCart(user);
  if (!cart.restaurant) {
    throw new CommerceError("EMPTY_CART", "Your cart is empty.", 400);
  }

  const currentHash = computeCartHash(cart.items, cart.total_amount);
  if (currentHash !== preview.cartHash) {
    throw new CommerceError(
      "CART_CHANGED",
      "Cart changed since preview_order was called. Call preview_order again.",
      400
    );
  }

  if (
    preview.requiresHighValueConfirm &&
    input.high_value_confirmed !== true
  ) {
    throw new CommerceError(
      "HIGH_VALUE_CONFIRMATION_REQUIRED",
      `Order total ₹${cart.total_amount} exceeds ₹${HIGH_VALUE_THRESHOLD_INR}. Ask the user to confirm again and pass high_value_confirmed=true.`,
      400,
      {
        total_amount: cart.total_amount,
        threshold: HIGH_VALUE_THRESHOLD_INR,
      }
    );
  }

  const orderId = `ORD-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const placedAt = new Date();

  await db.transaction(async (tx) => {
    const updated = await tx
      .update(orderPreviews)
      .set({ used: true })
      .where(
        and(eq(orderPreviews.id, preview.id), eq(orderPreviews.used, false))
      )
      .returning({ id: orderPreviews.id });

    if (updated.length === 0) {
      throw new CommerceError(
        "CONFIRMATION_ALREADY_USED",
        "This confirmation_id has already been used.",
        400
      );
    }

    await tx.insert(orders).values({
      id: orderId,
      userId: user.id,
      restaurantId: cart.restaurant!.id,
      restaurantName: cart.restaurant!.name,
      deliveryAddress: user.address,
      totalAmount: cart.total_amount,
      etaMinutes: cart.eta_minutes,
      status: "PLACED",
      confirmationId: preview.id,
      placedAt,
    });

    await tx.insert(orderItems).values(
      cart.items.map((item) => ({
        id: crypto.randomUUID(),
        orderId,
        dishId: item.dish_id,
        dishName: item.name,
        unitPrice: item.unit_price,
        quantity: item.quantity,
      }))
    );

    await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
  });

  return {
    order_id: orderId,
    status: "PLACED" as OrderStatus,
    restaurant: cart.restaurant,
    items: cart.items,
    total_amount: cart.total_amount,
    eta_minutes: cart.eta_minutes,
    delivery_address: user.address,
    placed_at: placedAt.toISOString(),
  };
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
      orderId ? `Order "${orderId}" was not found.` : "No orders found for this user.",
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
      .where(eq(orders.id, orderRow.id));
  }

  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderRow.id));

  const currentIdx = LIFECYCLE_STAGES.findIndex(
    (s) => s.status === simulatedStatus
  );

  return {
    order_id: orderRow.id,
    status: simulatedStatus,
    restaurant_id: orderRow.restaurantId,
    restaurant_name: orderRow.restaurantName,
    delivery_address: orderRow.deliveryAddress,
    total_amount: orderRow.totalAmount,
    eta_minutes: simulatedStatus === "DELIVERED" ? 0 : orderRow.etaMinutes,
    placed_at: orderRow.placedAt.toISOString(),
    cancelled_at: orderRow.cancelledAt?.toISOString() ?? null,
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
  const [orderRow] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId.trim()), eq(orders.userId, user.id)))
    .limit(1);

  if (!orderRow) {
    throw new CommerceError(
      "ORDER_NOT_FOUND",
      `Order "${orderId}" was not found.`,
      404
    );
  }

  const liveStatus = computeSimulatedStatus(orderRow.status, orderRow.placedAt);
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
  await db
    .update(orders)
    .set({ status: "CANCELLED", cancelledAt })
    .where(eq(orders.id, orderRow.id));

  return {
    order_id: orderRow.id,
    status: "CANCELLED" as OrderStatus,
    restaurant_name: orderRow.restaurantName,
    total_amount: orderRow.totalAmount,
    cancelled_at: cancelledAt.toISOString(),
  };
}

export async function listUserOrders(user: SafeUser) {
  const db = getDb();
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt))
    .limit(10);

  const results = [];
  for (const row of rows) {
    const liveStatus = computeSimulatedStatus(row.status, row.placedAt);
    if (liveStatus !== row.status) {
      await db
        .update(orders)
        .set({ status: liveStatus })
        .where(eq(orders.id, row.id));
    }
    const items = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, row.id));
    results.push({
      order_id: row.id,
      status: liveStatus,
      restaurant_id: row.restaurantId,
      restaurant_name: row.restaurantName,
      total_amount: row.totalAmount,
      eta_minutes: liveStatus === "DELIVERED" ? 0 : row.etaMinutes,
      placed_at: row.placedAt.toISOString(),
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

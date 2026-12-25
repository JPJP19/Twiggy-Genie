"use client";

import { useState } from "react";
import type { ToolInvocation } from "ai";
import {
  Check,
  Clock,
  Flame,
  Info,
  MapPin,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Star,
  Store,
} from "lucide-react";
import type { DietType } from "@/db/schema";
import { isDietCompatible, type FoodSafetyProfile } from "@/lib/guardrails";
import type { CartData } from "./CartSidebar";
import { LiveOrderCard } from "./LiveOrderCard";

interface DishResult {
  id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  eta_minutes: number;
  rating: number;
  safe_for_user?: boolean;
  food_safety?: FoodSafetyProfile;
}

interface RestaurantResult {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  rating: number;
  open_hours: string;
  within_open_hours?: boolean;
  is_open: boolean;
  price_band: number;
  distance_km?: number;
  road_distance_km?: number;
  traffic_condition?: "peak" | "normal";
  estimated_eta_minutes?: number;
  matching_dishes?: DishResult[];
}

interface PreviewResult {
  confirmation_id: string;
  restaurant: { id: string; name: string; city: string; is_open: boolean } | null;
  items: {
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }[];
  subtotal_amount?: number;
  delivery_fee?: number;
  platform_fee?: number;
  gst_amount?: number;
  discount_amount?: number;
  total_amount: number;
  eta_minutes: number;
  delivery_address: string;
  requires_high_value_confirm: boolean;
  high_value_notice: string | null;
}

interface PlacedOrderResult {
  order_id: string;
  status: string;
  restaurant?: { name: string };
  restaurant_name?: string;
  total_amount: number;
  eta_minutes: number;
}

interface SubstitutionAlt {
  dish_id: string;
  name: string;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  price: number;
  eta_minutes: number;
  rating: number;
  food_safety?: FoodSafetyProfile;
}

export function InteractiveToolCards({
  invocations,
  userDiet,
  cart,
  onCartUpdated,
  onOrderPlaced,
  onAskGenie,
}: {
  invocations: ToolInvocation[];
  userDiet: DietType;
  cart: CartData;
  onCartUpdated: (next: CartData) => void;
  onOrderPlaced: () => void;
  onAskGenie: (prompt: string) => void;
}) {
  const [addingId, setAddingId] = useState<string | null>(null);
  const [justAddedIds, setJustAddedIds] = useState<Record<string, boolean>>({});
  const [openSafetyIds, setOpenSafetyIds] = useState<Record<string, boolean>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [highValueChecks, setHighValueChecks] = useState<Record<string, boolean>>({});
  const [placingId, setPlacingId] = useState<string | null>(null);
  const [placedFromPreview, setPlacedFromPreview] = useState<
    Record<string, PlacedOrderResult>
  >({});
  const [dishTypeFilter, setDishTypeFilter] = useState<
    "all" | "veg" | "egg" | "nonveg"
  >("all");

  const allowedFilters: ("all" | "veg" | "egg" | "nonveg")[] =
    userDiet === "nonveg"
      ? ["all", "veg", "egg", "nonveg"]
      : userDiet === "eggetarian"
        ? ["all", "veg", "egg"]
        : [];

  const completed = invocations.filter(
    (inv): inv is Extract<typeof inv, { state: "result" }> =>
      inv.state === "result" &&
      typeof inv.result === "object" &&
      inv.result !== null
  );

  if (completed.length === 0) return null;

  const cartQtyMap = new Map(
    cart.items.map((item) => [item.dish_id, item.quantity])
  );

  async function handleAddDish(dishId: string, restaurantId?: string) {
    setAddingId(dishId);
    setActionError(null);
    try {
      const clearExisting =
        Boolean(cart.restaurant) &&
        Boolean(restaurantId) &&
        cart.restaurant?.id !== restaurantId;

      const res = await fetch("/api/cart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dish_id: dishId,
          quantity: 1,
          clear_existing: clearExisting,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionError(data.message || "Could not add dish.");
        return;
      }
      onCartUpdated(data);
      setJustAddedIds((prev) => ({ ...prev, [dishId]: true }));
      setTimeout(() => {
        setJustAddedIds((prev) => ({ ...prev, [dishId]: false }));
      }, 1500);
    } finally {
      setAddingId(null);
    }
  }

  async function handleConfirmPreview(preview: PreviewResult) {
    setPlacingId(preview.confirmation_id);
    setActionError(null);
    try {
      if (preview.requires_high_value_confirm) {
        if (!highValueChecks[preview.confirmation_id]) {
          setActionError("Please confirm the high-value total above ₹2,000.");
          return;
        }
        const approveRes = await fetch(
          `/api/orders/preview/${encodeURIComponent(preview.confirmation_id)}/approve`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ expected_total: preview.total_amount }),
          }
        );
        if (!approveRes.ok) {
          const d = await approveRes.json().catch(() => ({}));
          setActionError(d.message || "Could not record high-value consent.");
          return;
        }
      }

      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmation_id: preview.confirmation_id,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionError(data.message || "Could not place order.");
        return;
      }
      setPlacedFromPreview((prev) => ({
        ...prev,
        [preview.confirmation_id]: data,
      }));
      onOrderPlaced();
    } finally {
      setPlacingId(null);
    }
  }

  function renderDishRow(
    dish: DishResult,
    restaurant: Pick<RestaurantResult, "id" | "is_open">
  ) {
    const qtyInCart = cartQtyMap.get(dish.id) ?? 0;
    const isJustAdded = justAddedIds[dish.id];
    const safetyOpen = Boolean(openSafetyIds[dish.id]);
    const disabled =
      !restaurant.is_open ||
      addingId === dish.id ||
      dish.safe_for_user === false;

    return (
      <div
        key={dish.id}
        className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2 space-y-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`inline-block h-2.5 w-2.5 shrink-0 rounded-xs border ${
                  dish.veg_type === "veg"
                    ? "border-emerald-600 bg-emerald-500"
                    : dish.veg_type === "egg"
                      ? "border-amber-600 bg-amber-500"
                      : "border-rose-600 bg-rose-500"
                }`}
              />
              <span className="text-xs font-semibold text-slate-900">
                {dish.name}
              </span>
              {dish.jain_friendly && (
                <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                  Jain
                </span>
              )}
              {dish.food_safety && (
                <button
                  type="button"
                  onClick={() =>
                    setOpenSafetyIds((p) => ({ ...p, [dish.id]: !p[dish.id] }))
                  }
                  className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    dish.food_safety.verification_status === "VERIFIED"
                      ? "bg-emerald-50 text-emerald-700"
                      : dish.food_safety.verification_status === "MAY_CONTAIN_RISK"
                        ? "bg-rose-50 text-rose-700"
                        : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {dish.food_safety.verification_status === "VERIFIED" ? (
                    <ShieldCheck className="h-3 w-3" />
                  ) : dish.food_safety.verification_status === "MAY_CONTAIN_RISK" ? (
                    <ShieldAlert className="h-3 w-3" />
                  ) : (
                    <Info className="h-3 w-3" />
                  )}
                  {dish.food_safety.verification_status === "VERIFIED"
                    ? "Verified"
                    : "Safety Info"}
                </button>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
              <span className="font-semibold text-slate-800">₹{dish.price}</span>
              <span className="inline-flex items-center gap-0.5">
                <Clock className="h-3 w-3" />
                {dish.eta_minutes}m
              </span>
              <span className="inline-flex items-center gap-0.5">
                <Flame className="h-3 w-3 text-orange-500" />
                {dish.spice_level === 0 ? "0/5 (Non-spicy)" : `${dish.spice_level}/5`}
              </span>
              <span className="inline-flex items-center gap-0.5">
                <Star className="h-3 w-3 text-amber-500" />
                {dish.rating}
              </span>
              {dish.allergens.length > 0 && (
                <span className="text-[10px] text-slate-400">
                  Contains: {dish.allergens.join(", ")}
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={disabled}
            onClick={() => handleAddDish(dish.id, restaurant.id)}
            className={`inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
              !restaurant.is_open
                ? "bg-slate-100 text-slate-400 cursor-not-allowed"
                : isJustAdded
                  ? "bg-emerald-600 text-white"
                  : "bg-orange-50 text-orange-700 border border-orange-200 hover:bg-orange-600 hover:text-white"
            }`}
          >
            {!restaurant.is_open ? (
              "Closed"
            ) : isJustAdded ? (
              <>
                <Check className="h-3.5 w-3.5" />
                Added
              </>
            ) : (
              <>
                <Plus className="h-3.5 w-3.5" />
                {qtyInCart > 0 ? `Add (${qtyInCart})` : "Add"}
              </>
            )}
          </button>
        </div>

        {safetyOpen && dish.food_safety && (
          <div className="rounded-md border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-600 space-y-0.5">
            {dish.food_safety.ingredient_list.length > 0 && (
              <div>
                <strong>Ingredients:</strong>{" "}
                {dish.food_safety.ingredient_list.join(", ")}
              </div>
            )}
            <div>
              <strong>Catalogue allergens:</strong>{" "}
              {dish.food_safety.contains_allergens.join(", ") || "None listed"}
              {dish.food_safety.may_contain_allergens.length > 0
                ? ` • May contain: ${dish.food_safety.may_contain_allergens.join(", ")}`
                : ""}
            </div>
            <div>
              <strong>Cross-contact risk:</strong>{" "}
              {dish.food_safety.shared_equipment
                ? "Shared equipment declared"
                : "Not declared"}
              {" • "}
              <strong>Verification:</strong>{" "}
              {dish.food_safety.allergen_verified_by || "Unverified (demo dataset)"}
            </div>
            <div className="text-slate-500">{dish.food_safety.safety_summary}</div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-3">
      {actionError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {actionError}
        </div>
      )}

      {allowedFilters.length > 0 &&
        completed.some(
          (c) =>
            c.toolName === "search_restaurants" || c.toolName === "get_menu"
        ) && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500">Filter dishes:</span>
            {allowedFilters.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setDishTypeFilter(f)}
                className={`rounded-full border px-2 py-0.5 text-[11px] capitalize transition-colors ${
                  dishTypeFilter === f
                    ? "border-orange-600 bg-orange-50 text-orange-700 font-semibold"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                {f === "nonveg" ? "Non-Veg" : f}
              </button>
            ))}
          </div>
        )}

      {completed.map((inv) => {
        const res = inv.result as Record<string, unknown>;
        if (res.error || res.ok === false) return null;

        if (
          inv.toolName === "search_restaurants" &&
          Array.isArray(res.restaurants) &&
          res.restaurants.length > 0
        ) {
          const restaurants = res.restaurants as RestaurantResult[];
          return (
            <div key={inv.toolCallId} className="space-y-2.5">
              {restaurants.slice(0, 4).map((rest) => (
                <div
                  key={rest.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Store className="h-3.5 w-3.5 text-orange-600" />
                        <span className="text-xs font-bold text-slate-900">
                          {rest.name}
                        </span>
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                            rest.is_open
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-rose-100 text-rose-700"
                          }`}
                        >
                          {rest.is_open ? "Open" : "Closed"}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                        <span>{rest.cuisine}</span>
                        <span>• ★ {rest.rating}</span>
                        <span>• {"₹".repeat(Math.max(1, rest.price_band || 1))}</span>
                        <span>• {rest.open_hours}</span>
                        {typeof rest.road_distance_km === "number" && (
                          <span className="inline-flex items-center gap-0.5">
                            • <MapPin className="h-3 w-3" /> {rest.road_distance_km} km road
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onAskGenie(`Show full menu for ${rest.name} (${rest.id})`)
                      }
                      className="shrink-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                    >
                      Full Menu
                    </button>
                  </div>

                  {rest.matching_dishes && rest.matching_dishes.length > 0 && (
                    <div className="space-y-1.5">
                      {rest.matching_dishes
                        .filter(
                          (d) =>
                            isDietCompatible(userDiet, {
                              vegType: d.veg_type,
                              jainFriendly: d.jain_friendly,
                            }) &&
                            (dishTypeFilter === "all" ||
                              d.veg_type === dishTypeFilter)
                        )
                        .slice(0, 5)
                        .map((d) => renderDishRow(d, rest))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          );
        }

        if (
          inv.toolName === "get_menu" &&
          typeof res.restaurant === "object" &&
          res.restaurant !== null &&
          Array.isArray(res.dishes)
        ) {
          const rest = res.restaurant as RestaurantResult;
          const dishes = res.dishes as DishResult[];
          const filteredOut = Number(res.filtered_out_for_safety ?? 0);

          return (
            <div
              key={inv.toolCallId}
              className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5">
                    <Store className="h-3.5 w-3.5 text-orange-600" />
                    <span className="text-xs font-bold text-slate-900">
                      {rest.name}
                    </span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                        rest.is_open
                          ? "bg-emerald-100 text-emerald-700"
                          : "bg-rose-100 text-rose-700"
                      }`}
                    >
                      {rest.is_open ? "Open" : "Closed"}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {rest.cuisine} • ★ {rest.rating} • {rest.open_hours}
                  </div>
                </div>
                {filteredOut > 0 && (
                  <span className="text-[10px] text-slate-500">
                    {filteredOut} hidden for diet/allergens
                  </span>
                )}
              </div>

              <div className="max-h-72 overflow-y-auto space-y-1.5 pr-0.5">
                {dishes
                  .filter(
                    (d) =>
                      isDietCompatible(userDiet, {
                        vegType: d.veg_type,
                        jainFriendly: d.jain_friendly,
                      }) &&
                      (dishTypeFilter === "all" ||
                        d.veg_type === dishTypeFilter)
                  )
                  .slice(0, 15)
                  .map((d) => renderDishRow(d, rest))}
              </div>
            </div>
          );
        }

        if (
          inv.toolName === "suggest_substitutions" &&
          Array.isArray(res.alternatives) &&
          res.alternatives.length > 0
        ) {
          const alts = res.alternatives as SubstitutionAlt[];
          return (
            <div
              key={inv.toolCallId}
              className="rounded-xl border border-amber-200 bg-amber-50/50 p-3 space-y-2"
            >
              <div className="text-xs font-semibold text-amber-900">
                Safe Alternatives ({alts.length})
              </div>
              <div className="space-y-1.5">
                {alts.map((alt) =>
                  renderDishRow(
                    {
                      id: alt.dish_id,
                      name: `${alt.name} (${alt.restaurant_name})`,
                      veg_type: alt.veg_type,
                      jain_friendly: alt.jain_friendly,
                      spice_level: alt.spice_level,
                      allergens: alt.food_safety?.contains_allergens ?? [],
                      price: alt.price,
                      eta_minutes: alt.eta_minutes,
                      rating: alt.rating,
                      food_safety: alt.food_safety,
                    },
                    { id: alt.restaurant_id, is_open: true }
                  )
                )}
              </div>
            </div>
          );
        }

        if (
          inv.toolName === "preview_order" &&
          typeof res.confirmation_id === "string"
        ) {
          const preview = res as unknown as PreviewResult;
          const alreadyPlaced = placedFromPreview[preview.confirmation_id];

          if (alreadyPlaced) {
            return (
              <LiveOrderCard
                key={inv.toolCallId}
                orderId={alreadyPlaced.order_id}
                initialStatus={alreadyPlaced.status}
                restaurantName={
                  alreadyPlaced.restaurant?.name ||
                  preview.restaurant?.name ||
                  "Restaurant"
                }
                totalAmount={alreadyPlaced.total_amount}
                etaMinutes={alreadyPlaced.eta_minutes}
                onStatusChange={onOrderPlaced}
              />
            );
          }

          return (
            <div
              key={inv.toolCallId}
              className="rounded-xl border border-orange-200 bg-orange-50/70 p-3 space-y-2 text-xs"
            >
              <div className="flex items-center justify-between font-bold text-slate-900">
                <span>Order Quote • {preview.restaurant?.name}</span>
                <span>₹{preview.total_amount}</span>
              </div>
              <div className="space-y-1 text-[11px] text-slate-700">
                {preview.items.map((item) => (
                  <div
                    key={item.dish_id}
                    className="flex items-center justify-between"
                  >
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <span>₹{item.line_total}</span>
                  </div>
                ))}
                {typeof preview.subtotal_amount === "number" && (
                  <div className="border-t border-orange-200/70 pt-1 text-[10px] text-slate-600 flex flex-wrap gap-2">
                    <span>Subtotal ₹{preview.subtotal_amount}</span>
                    <span>• Delivery ₹{preview.delivery_fee ?? 0}</span>
                    <span>• Fee+GST ₹{(preview.platform_fee ?? 0) + (preview.gst_amount ?? 0)}</span>
                    {(preview.discount_amount ?? 0) > 0 && (
                      <span className="text-emerald-700">
                        • Discount -₹{preview.discount_amount}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className="text-[11px] text-slate-500">
                Deliver to: {preview.delivery_address} • ETA ~
                {preview.eta_minutes} min
              </div>

              {preview.requires_high_value_confirm && (
                <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900 cursor-pointer">
                  <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <input
                    type="checkbox"
                    checked={Boolean(highValueChecks[preview.confirmation_id])}
                    onChange={(e) =>
                      setHighValueChecks((prev) => ({
                        ...prev,
                        [preview.confirmation_id]: e.target.checked,
                      }))
                    }
                    className="mt-0.5"
                  />
                  <span>
                    Confirm high-value order above ₹2,000 (₹{preview.total_amount})
                  </span>
                </label>
              )}

              <button
                type="button"
                disabled={
                  placingId === preview.confirmation_id ||
                  (preview.requires_high_value_confirm &&
                    !highValueChecks[preview.confirmation_id])
                }
                onClick={() => handleConfirmPreview(preview)}
                className="w-full rounded-lg bg-orange-600 py-2 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
              >
                {placingId === preview.confirmation_id
                  ? "Placing Order..."
                  : "Confirm & Place Order"}
              </button>
            </div>
          );
        }

        if (
          (inv.toolName === "place_order" || inv.toolName === "track_order") &&
          typeof res.order_id === "string"
        ) {
          const ord = res as unknown as PlacedOrderResult;
          return (
            <LiveOrderCard
              key={inv.toolCallId}
              orderId={ord.order_id}
              initialStatus={ord.status}
              restaurantName={
                ord.restaurant?.name || ord.restaurant_name || "Restaurant"
              }
              totalAmount={ord.total_amount}
              etaMinutes={ord.eta_minutes}
              onStatusChange={onOrderPlaced}
            />
          );
        }

        return null;
      })}
    </div>
  );
}

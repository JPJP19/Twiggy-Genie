"use client";

import { useState } from "react";
import type { ToolInvocation } from "ai";
import {
  Check,
  Clock,
  Flame,
  Info,
  MapPin,
  Minus,
  Plus,
  ShieldAlert,
  Sparkles,
  Star,
  Store,
  Utensils,
} from "lucide-react";
import type { DietType } from "@/db/schema";
import { getDishImageUrl, getRestaurantImageUrl } from "@/lib/food-images";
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
  prep_minutes?: number;
  eta_minutes: number;
  rating: number;
  safe_for_user?: boolean;
  declared_allergens_clear?: boolean;
  allergy_warning?: string | null;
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
  allergy_warnings?: string[];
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
  prep_minutes?: number;
  eta_minutes: number;
  rating: number;
  food_safety?: FoodSafetyProfile;
}

function VegDot({ type }: { type: "veg" | "egg" | "nonveg" }) {
  const styles =
    type === "veg"
      ? { box: "border-[#1B4D3E]", dot: "bg-[#1B4D3E]", label: "Vegetarian" }
      : type === "egg"
        ? { box: "border-amber-600", dot: "bg-amber-500", label: "Contains egg" }
        : { box: "border-rose-600", dot: "bg-rose-600", label: "Non-vegetarian" };

  return (
    <span
      title={styles.label}
      className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border-[1.5px] bg-white ${styles.box}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${styles.dot}`} />
    </span>
  );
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
  const [busyId, setBusyId] = useState<string | null>(null);
  const [justAddedIds, setJustAddedIds] = useState<Record<string, boolean>>({});
  const [openSafetyIds, setOpenSafetyIds] = useState<Record<string, boolean>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingAck, setPendingAck] = useState<{
    dishId: string;
    restaurantId?: string;
    quantity?: number;
    mode: "add" | "set";
    message: string;
  } | null>(null);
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

  async function handleAddDish(
    dishId: string,
    restaurantId?: string,
    acknowledgeUnverifiedRisk = false
  ) {
    setBusyId(dishId);
    setActionError(null);
    if (acknowledgeUnverifiedRisk) {
      setPendingAck(null);
    }
    try {
      let acknowledgementId: string | undefined;
      if (acknowledgeUnverifiedRisk) {
        const ackRes = await fetch("/api/allergen-ack", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dish_id: dishId,
            expected_warning: pendingAck?.message,
          }),
        });
        const ackData = await ackRes.json().catch(() => ({}));
        if (!ackRes.ok) {
          setActionError(
            ackData.message || ackData.error || "Could not record allergen risk consent."
          );
          return;
        }
        acknowledgementId = ackData.acknowledgement_id;
      }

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
          acknowledgement_id: acknowledgementId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.error === "UNVERIFIED_CROSS_CONTACT_ACK_REQUIRED") {
          setPendingAck({
            dishId,
            restaurantId,
            mode: "add",
            message:
              data.warning_snapshot ||
              data.message ||
              "Cross-contamination and ingredient data for this dish are unverified. Acknowledge risk to add anyway?",
          });
          return;
        }
        setActionError(data.message || "Could not add dish.");
        return;
      }
      setPendingAck(null);
      onCartUpdated(data);
      setJustAddedIds((prev) => ({ ...prev, [dishId]: true }));
      setTimeout(() => {
        setJustAddedIds((prev) => ({ ...prev, [dishId]: false }));
      }, 1400);
    } finally {
      setBusyId(null);
    }
  }

  async function handleSetQty(
    dishId: string,
    quantity: number,
    acknowledgeUnverifiedRisk = false
  ) {
    setBusyId(dishId);
    setActionError(null);
    if (acknowledgeUnverifiedRisk) {
      setPendingAck(null);
    }
    try {
      let acknowledgementId: string | undefined;
      if (acknowledgeUnverifiedRisk) {
        const ackRes = await fetch("/api/allergen-ack", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dish_id: dishId,
            expected_warning: pendingAck?.message,
          }),
        });
        const ackData = await ackRes.json().catch(() => ({}));
        if (!ackRes.ok) {
          setActionError(
            ackData.message || ackData.error || "Could not record allergen risk consent."
          );
          return;
        }
        acknowledgementId = ackData.acknowledgement_id;
      }

      const res = await fetch("/api/cart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dish_id: dishId,
          quantity: Math.max(0, quantity),
          mode: "set",
          acknowledgement_id: acknowledgementId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.error === "UNVERIFIED_CROSS_CONTACT_ACK_REQUIRED") {
          setPendingAck({
            dishId,
            quantity: Math.max(0, quantity),
            mode: "set",
            message:
              data.warning_snapshot ||
              data.message ||
              "Cross-contamination and ingredient data for this dish are unverified. Acknowledge risk to update quantity?",
          });
          return;
        }
        setActionError(data.message || "Could not update quantity.");
        return;
      }
      setPendingAck(null);
      onCartUpdated(data);
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmPreview(preview: PreviewResult) {
    setPlacingId(preview.confirmation_id);
    setActionError(null);
    try {
      const confirmRes = await fetch(
        `/api/orders/preview/${encodeURIComponent(preview.confirmation_id)}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expected_total: preview.total_amount }),
        }
      );
      if (!confirmRes.ok) {
        const d = await confirmRes.json().catch(() => ({}));
        setActionError(d.message || "Could not record quote confirmation.");
        return;
      }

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
    restaurant: Pick<RestaurantResult, "id" | "is_open"> & { cuisine?: string }
  ) {
    const qtyInCart = cartQtyMap.get(dish.id) ?? 0;
    const isJustAdded = justAddedIds[dish.id];
    const safetyOpen = Boolean(openSafetyIds[dish.id]);
    const blockedInCatalogue =
      dish.declared_allergens_clear !== undefined
        ? !dish.declared_allergens_clear
        : dish.safe_for_user === false;
    const disabled =
      !restaurant.is_open ||
      busyId === dish.id ||
      blockedInCatalogue;
    const imgUrl = getDishImageUrl(dish.name, restaurant.cuisine);
    const vStatus = dish.food_safety?.verification_status;

    return (
      <div
        key={dish.id}
        className="group rounded-xl border border-[#EADFD0] bg-white p-2.5 transition-all hover:border-[#D9C6AE] hover:shadow-xs space-y-2"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <img
              src={imgUrl}
              alt={dish.name}
              loading="lazy"
              className="h-16 w-16 shrink-0 rounded-xl object-cover border border-[#EADFD0] bg-[#F5EDE1]"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <VegDot type={dish.veg_type} />
                <span className="text-xs font-bold text-[#1C1917] leading-snug">
                  {dish.name}
                </span>
                {dish.jain_friendly && (
                  <span className="rounded-full bg-[#EAF3EF] px-2 py-0.5 text-[10px] font-semibold text-[#1B4D3E] border border-[#C8DDD4]">
                    Jain
                  </span>
                )}
                {dish.food_safety && (
                  <button
                    type="button"
                    onClick={() =>
                      setOpenSafetyIds((p) => ({ ...p, [dish.id]: !p[dish.id] }))
                    }
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold border transition-colors ${
                      vStatus === "MAY_CONTAIN_RISK"
                        ? "bg-rose-50 text-rose-700 border-rose-200"
                        : "bg-[#FAF6F0] text-[#57534E] border-[#EADFD0] hover:bg-[#F5EDE1]"
                    }`}
                  >
                    {vStatus === "MAY_CONTAIN_RISK" ? (
                      <ShieldAlert className="h-3 w-3" />
                    ) : (
                      <Info className="h-3 w-3" />
                    )}
                    {vStatus === "MAY_CONTAIN_RISK"
                      ? "Cross-Contact Risk"
                      : "Allergen Info"}
                  </button>
                )}
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#57534E]">
                <span className="text-xs font-extrabold text-[#1C1917]">
                  ₹{dish.price}
                </span>
                <span className="inline-flex items-center gap-0.5">
                  <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                  <span className="font-semibold text-[#1C1917]">{dish.rating}</span>
                </span>
                <span className="inline-flex items-center gap-0.5">
                  <Clock className="h-3 w-3 text-[#8A8178]" />
                  {typeof dish.prep_minutes === "number"
                    ? `${dish.prep_minutes}m prep • ~${dish.eta_minutes}m est.`
                    : `~${dish.eta_minutes}m est.`}
                </span>
                <span className="inline-flex items-center gap-0.5">
                  <Flame className="h-3 w-3 text-[#E85A1B]" />
                  {dish.spice_level === 0
                    ? "Non-spicy (0/5)"
                    : `Spice ${dish.spice_level}/5`}
                </span>
              </div>

              {dish.allergens.length > 0 && (
                <div className="mt-1 text-[10px] font-medium text-amber-800">
                  Contains: {dish.allergens.join(", ")}
                </div>
              )}
              {dish.allergy_warning && (
                <div className="mt-1 text-[10px] font-medium text-rose-700">
                  {dish.allergy_warning}
                </div>
              )}
            </div>
          </div>

          <div className="shrink-0 pt-0.5">
            {!restaurant.is_open ? (
              <span className="inline-block rounded-lg bg-[#F5EDE1] px-2.5 py-1.5 text-[11px] font-semibold text-[#8A8178]">
                Closed
              </span>
            ) : qtyInCart > 0 ? (
              <div className="inline-flex items-center gap-1 rounded-xl border border-[#C8DDD4] bg-[#EAF3EF] px-1 py-0.5 shadow-2xs">
                <button
                  type="button"
                  disabled={busyId === dish.id}
                  onClick={() => handleSetQty(dish.id, qtyInCart - 1)}
                  aria-label={`Decrease ${dish.name}`}
                  className="rounded-lg p-1 text-[#1B4D3E] hover:bg-white transition-colors"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <span className="min-w-[1.25rem] text-center text-xs font-bold text-[#1B4D3E]">
                  {qtyInCart}
                </span>
                <button
                  type="button"
                  disabled={busyId === dish.id}
                  onClick={() => handleSetQty(dish.id, qtyInCart + 1)}
                  aria-label={`Increase ${dish.name}`}
                  className="rounded-lg p-1 text-[#1B4D3E] hover:bg-white transition-colors"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={disabled}
                onClick={() => handleAddDish(dish.id, restaurant.id)}
                className={`inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-bold transition-all shadow-2xs ${
                  isJustAdded
                    ? "bg-[#1B4D3E] text-white"
                    : "border border-[#E85A1B]/30 bg-[#FFF2EB] text-[#C9460E] hover:bg-[#E85A1B] hover:text-white hover:border-[#E85A1B]"
                }`}
              >
                {isJustAdded ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    Added
                  </>
                ) : (
                  <>
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {pendingAck && pendingAck.dishId === dish.id && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-950 space-y-2">
            <p className="font-medium leading-snug">{pendingAck.message}</p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busyId === dish.id}
                onClick={() =>
                  pendingAck.mode === "set" && typeof pendingAck.quantity === "number"
                    ? handleSetQty(dish.id, pendingAck.quantity, true)
                    : handleAddDish(dish.id, pendingAck.restaurantId, true)
                }
                className="rounded-lg bg-amber-800 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-900"
              >
                Acknowledge Risk &amp; Add
              </button>
              <button
                type="button"
                onClick={() => setPendingAck(null)}
                className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {safetyOpen && dish.food_safety && (
          <div className="rounded-xl border border-[#EADFD0] bg-[#FAF6F0] p-2.5 text-[11px] text-[#44403C] space-y-1">
            {dish.food_safety.ingredient_list.length > 0 && (
              <div>
                <strong className="text-[#1C1917]">Declared ingredients:</strong>{" "}
                {dish.food_safety.ingredient_list.join(", ")}
              </div>
            )}
            <div className="flex flex-wrap gap-x-3 gap-y-0.5">
              <span>
                <strong className="text-[#1C1917]">Catalogue allergens:</strong>{" "}
                {dish.food_safety.contains_allergens.join(", ") || "None listed"}
              </span>
              {dish.food_safety.may_contain_allergens.length > 0 && (
                <span>
                  <strong className="text-[#1C1917]">May contain:</strong>{" "}
                  {dish.food_safety.may_contain_allergens.join(", ")}
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-3">
      {actionError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
          {actionError}
        </div>
      )}

      {allowedFilters.length > 0 &&
        completed.some(
          (c) =>
            c.toolName === "search_restaurants" || c.toolName === "get_menu"
        ) && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-[#57534E]">
              Dietary filter:
            </span>
            {allowedFilters.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setDishTypeFilter(f)}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold capitalize transition-colors ${
                  dishTypeFilter === f
                    ? "border-[#1B4D3E] bg-[#1B4D3E] text-white"
                    : "border-[#EADFD0] bg-white text-[#57534E] hover:bg-[#FAF6F0]"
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
            <div key={inv.toolCallId} className="space-y-3">
              {restaurants.slice(0, 4).map((rest) => {
                const restPhoto = getRestaurantImageUrl(rest.cuisine, rest.name);
                return (
                  <div
                    key={rest.id}
                    className="animate-card-in overflow-hidden rounded-2xl border border-[#EADFD0] bg-[#FFFDF9] shadow-xs"
                  >
                    <div className="relative h-28 w-full overflow-hidden bg-[#F5EDE1]">
                      <img
                        src={restPhoto}
                        alt={`${rest.name} — ${rest.cuisine}`}
                        loading="lazy"
                        className="h-full w-full object-cover transition-transform duration-500 hover:scale-105"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent" />
                      <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold shadow-xs ${
                            rest.is_open
                              ? "bg-[#1B4D3E] text-white"
                              : "bg-rose-600 text-white"
                          }`}
                        >
                          {rest.is_open ? "Open Now" : "Closed"}
                        </span>
                        <span className="rounded-full bg-white/95 px-2 py-0.5 text-[10px] font-semibold text-[#1C1917] shadow-xs">
                          {rest.cuisine}
                        </span>
                      </div>
                      <div className="absolute top-2.5 right-2.5 flex items-center gap-1 rounded-full bg-white/95 px-2 py-0.5 text-[11px] font-bold text-[#1C1917] shadow-xs">
                        <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                        <span>{rest.rating}</span>
                      </div>
                      <div className="absolute bottom-2.5 left-3 right-3 flex items-end justify-between gap-2 text-white">
                        <div>
                          <div className="font-display text-sm font-bold tracking-tight drop-shadow-xs">
                            {rest.name}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-white/90">
                            <span>{"₹".repeat(Math.max(1, rest.price_band || 1))}</span>
                            <span>• {rest.open_hours}</span>
                            {typeof rest.road_distance_km === "number" && (
                              <span className="inline-flex items-center gap-0.5">
                                • <MapPin className="h-3 w-3" /> ~{rest.road_distance_km} km
                              </span>
                            )}
                            {typeof rest.estimated_eta_minutes === "number" && (
                              <span>• ~{rest.estimated_eta_minutes}m est.</span>
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            onAskGenie(
                              `Show full menu for ${rest.name} (${rest.id})`
                            )
                          }
                          className="shrink-0 rounded-xl bg-white/95 px-2.5 py-1 text-[11px] font-bold text-[#1C1917] shadow-xs hover:bg-[#E85A1B] hover:text-white transition-colors"
                        >
                          Full Menu
                        </button>
                      </div>
                    </div>

                    {rest.matching_dishes && rest.matching_dishes.length > 0 && (
                      <div className="p-3 space-y-2">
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
                );
              })}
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
          const restPhoto = getRestaurantImageUrl(rest.cuisine, rest.name);

          return (
            <div
              key={inv.toolCallId}
              className="animate-card-in overflow-hidden rounded-2xl border border-[#EADFD0] bg-[#FFFDF9] shadow-xs"
            >
              <div className="relative h-24 w-full overflow-hidden bg-[#F5EDE1]">
                <img
                  src={restPhoto}
                  alt={rest.name}
                  loading="lazy"
                  className="h-full w-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
                <div className="absolute bottom-2.5 left-3 right-3 flex items-end justify-between gap-2 text-white">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <Store className="h-3.5 w-3.5 text-[#FFA074]" />
                      <span className="font-display text-sm font-bold">
                        {rest.name}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          rest.is_open ? "bg-[#1B4D3E]" : "bg-rose-600"
                        }`}
                      >
                        {rest.is_open ? "Open" : "Closed"}
                      </span>
                    </div>
                    <div className="text-[11px] text-white/90">
                      {rest.cuisine} • ★ {rest.rating} • {rest.open_hours}
                    </div>
                  </div>
                  {filteredOut > 0 && (
                    <span className="rounded-full bg-black/55 px-2.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
                      {filteredOut} blocked by diet/allergens
                    </span>
                  )}
                </div>
              </div>

              <div className="max-h-80 overflow-y-auto p-3 space-y-2">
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
              className="animate-card-in rounded-2xl border border-[#C8DDD4] bg-[#EAF3EF]/50 p-3 space-y-2"
            >
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#1B4D3E]">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Safe Alternatives Matching Your Profile ({alts.length})</span>
              </div>
              <div className="space-y-2">
                {alts.map((alt) =>
                  renderDishRow(
                    {
                      id: alt.dish_id,
                      name: `${alt.name} • ${alt.restaurant_name}`,
                      veg_type: alt.veg_type,
                      jain_friendly: alt.jain_friendly,
                      spice_level: alt.spice_level,
                      allergens: alt.food_safety?.contains_allergens ?? [],
                      price: alt.price,
                      prep_minutes: alt.prep_minutes,
                      eta_minutes: alt.eta_minutes,
                      rating: alt.rating,
                      food_safety: alt.food_safety,
                    },
                    { id: alt.restaurant_id, is_open: true, cuisine: alt.cuisine }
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
              className="animate-card-in rounded-2xl border border-[#EADFD0] bg-[#FFFDF9] p-4 space-y-3 text-xs shadow-xs"
            >
              <div className="flex items-center justify-between border-b border-[#EADFD0] pb-2.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#EAF3EF] text-[#1B4D3E]">
                    <Utensils className="h-3.5 w-3.5" />
                  </span>
                  <div>
                    <div className="text-xs font-bold text-[#1C1917]">
                      Order Preview • {preview.restaurant?.name}
                    </div>
                    <div className="text-[10.5px] text-[#1B4D3E] font-medium">
                      Filtered by your diet &amp; declared allergens
                    </div>
                  </div>
                </div>
                <span className="text-sm font-extrabold text-[#1C1917]">
                  ₹{preview.total_amount}
                </span>
              </div>

              <div className="space-y-1.5 text-[11.5px] text-[#44403C]">
                {preview.items.map((item) => (
                  <div
                    key={item.dish_id}
                    className="flex items-center justify-between"
                  >
                    <span className="font-medium">
                      {item.quantity} × {item.name}
                    </span>
                    <span className="font-semibold text-[#1C1917]">
                      ₹{item.line_total}
                    </span>
                  </div>
                ))}
                {typeof preview.subtotal_amount === "number" && (
                  <div className="border-t border-dashed border-[#EADFD0] pt-2 text-[11px] text-[#6B635B] flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>Subtotal ₹{preview.subtotal_amount}</span>
                    <span>• Delivery ₹{preview.delivery_fee ?? 0}</span>
                    <span>
                      • Fee &amp; GST ₹
                      {(preview.platform_fee ?? 0) + (preview.gst_amount ?? 0)}
                    </span>
                    {(preview.discount_amount ?? 0) > 0 && (
                      <span className="font-semibold text-[#1B4D3E]">
                        • Discount -₹{preview.discount_amount}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="rounded-xl bg-[#FAF6F0] px-3 py-2 text-[11px] text-[#57534E] border border-[#EADFD0]">
                <strong className="text-[#1C1917]">Deliver to:</strong>{" "}
                {preview.delivery_address} • Est. ~{preview.eta_minutes} min
              </div>

              {preview.requires_high_value_confirm && (
                <label className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-950 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(highValueChecks[preview.confirmation_id])}
                    onChange={(e) =>
                      setHighValueChecks((prev) => ({
                        ...prev,
                        [preview.confirmation_id]: e.target.checked,
                      }))
                    }
                    className="mt-0.5 accent-[#E85A1B]"
                  />
                  <span>
                    Confirm high-value order exceeding ₹2,000 (₹
                    {preview.total_amount})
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
                className="w-full rounded-xl bg-gradient-to-r from-[#E85A1B] to-[#D1490F] py-2.5 text-xs font-bold text-white shadow-xs hover:brightness-105 disabled:opacity-50 transition-all"
              >
                {placingId === preview.confirmation_id
                  ? "Placing Order..."
                  : `Confirm & Place Order • ₹${preview.total_amount}`}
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

"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  Users,
  Plus,
  ArrowLeft,
  ShieldCheck,
  Search,
  Flame,
  Star,
  Trash2,
} from "lucide-react";
import type { VegType } from "@/db/schema";
import { getDishImageUrl, getRestaurantImageUrl } from "@/lib/food-images";
import { findAllergenConflicts, isDietCompatible } from "@/lib/guardrails";
import { TwiggyLogo } from "@/components/TwiggyLogo";

const ALLERGENS = [
  "peanut",
  "dairy",
  "gluten",
  "soy",
  "egg",
  "tree_nut",
  "shellfish",
];

interface GroupPayload {
  group_order: {
    id: string;
    hostName: string;
    city: string;
    restaurantId: string | null;
    status: string;
    deadlineAt: string | null;
    isHost: boolean;
  };
  compatibility: {
    compatible_dish_count: number;
    dietary_privacy_protected?: boolean;
  };
  selected_restaurant: {
    id: string;
    name: string;
    cuisine: string;
    rating: number;
    open_hours: string;
    description: string;
  } | null;
  open_restaurants: {
    id: string;
    name: string;
    cuisine: string;
    rating: number;
  }[];
  menu: {
    id: string;
    name: string;
    veg_type: string;
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    may_contain_allergens?: string[];
    ingredient_list?: string[];
    shared_equipment?: boolean;
    group_compatible?: boolean;
    price: number;
    rating: number;
  }[];
  items: {
    id: string;
    contributor_name: string;
    dish_id: string;
    dish_name: string;
    unit_price: number;
    veg_type: string;
    quantity: number;
    can_remove?: boolean;
  }[];
  subtotal_amount: number;
}

function GroupOrderInner() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const groupId = params.id;
  const inviteToken = searchParams.get("token") || "";

  const [data, setData] = useState<GroupPayload | null>(null);
  const [friendName, setFriendName] = useState("");
  const [diet, setDiet] = useState<"veg" | "jain" | "eggetarian" | "nonveg">(
    "veg"
  );
  const [allergens, setAllergens] = useState<string[]>([]);
  const [participantToken, setParticipantToken] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    return window.localStorage.getItem(`twiggy_grp_tok_${groupId}`) || "";
  });
  const [restaurantFilter, setRestaurantFilter] = useState("");
  const [pendingGroupAck, setPendingGroupAck] = useState<{
    dishId: string;
    message: string;
  } | null>(null);
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(
      `/api/group-orders/${encodeURIComponent(groupId)}?token=${encodeURIComponent(inviteToken)}`
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setError(body.error || "Group order link is invalid or expired.");
      return;
    }
    setData(await res.json());
  }, [groupId, inviteToken]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  const toggleAllergen = (item: string) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  };

  async function selectRestaurant(restaurantId: string) {
    setBusy(true);
    setError(null);
    setConfirmSwitch(false);
    try {
      const res = await fetch(
        `/api/group-orders/${encodeURIComponent(groupId)}/items`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ restaurant_id: restaurantId }),
        }
      );
      if (!res.ok) {
        const d = await res.json();
        setError(d.error || "Only the host can pick the restaurant.");
        return;
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function backToRestaurantList(clearItems: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/group-orders/${encodeURIComponent(groupId)}/items`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            restaurant_id: null,
            clear_items: clearItems,
          }),
        }
      );
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        if (res.status === 409 && d.requires_clear_confirmation) {
          setConfirmSwitch(true);
          return;
        }
        setError(d.error || "Could not switch restaurants.");
        return;
      }
      setConfirmSwitch(false);
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function addItem(dishId: string, acknowledgeUnverifiedRisk = false) {
    if (!friendName.trim()) {
      setError("Please enter your name first before adding dishes.");
      return;
    }
    setBusy(true);
    setError(null);
    if (acknowledgeUnverifiedRisk) {
      setPendingGroupAck(null);
    }
    try {
      const res = await fetch(
        `/api/group-orders/${encodeURIComponent(groupId)}/items`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: inviteToken,
            participant_token: participantToken || undefined,
            contributor_name: friendName.trim(),
            participant_diet: diet,
            participant_allergens: allergens,
            dish_id: dishId,
            quantity: 1,
            acknowledge_unverified_risk: acknowledgeUnverifiedRisk,
          }),
        }
      );
      const body = await res.json();
      if (!res.ok) {
        if (body.code === "UNVERIFIED_CROSS_CONTACT_ACK_REQUIRED") {
          setPendingGroupAck({
            dishId,
            message:
              body.error ||
              "Cross-contamination and ingredient records are unverified. Acknowledge risk to add?",
          });
          return;
        }
        setError(body.error || "Could not add dish.");
        return;
      }
      setPendingGroupAck(null);
      if (body.participant_token && typeof window !== "undefined") {
        setParticipantToken(body.participant_token);
        window.localStorage.setItem(
          `twiggy_grp_tok_${groupId}`,
          body.participant_token
        );
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function removeItem(itemId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/group-orders/${encodeURIComponent(groupId)}/items`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: inviteToken,
            item_id: itemId,
            participant_token: participantToken || undefined,
          }),
        }
      );
      const body = await res.json();
      if (!res.ok) {
        setError(body.error || "Could not remove item.");
        return;
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (error && !data) {
    return (
      <div className="min-h-screen bg-[#FAF6F0] flex items-center justify-center p-4">
        <div className="mx-auto max-w-md rounded-3xl border border-[#EADFD0] bg-[#FFFDF9] p-8 text-center shadow-sm">
          <p className="text-sm font-semibold text-rose-600">{error}</p>
          <Link
            href="/"
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-[#E85A1B] px-4 py-2 text-xs font-bold text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Twiggy Genie
          </Link>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen bg-[#FAF6F0] p-12 text-center text-sm font-medium text-[#57534E]">
        Loading group order...
      </div>
    );
  }

  const filteredRestaurants = (data.open_restaurants || []).filter((rest) => {
    const q = restaurantFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      rest.name.toLowerCase().includes(q) ||
      rest.cuisine.toLowerCase().includes(q)
    );
  });

  const visibleMenu = (data.menu || []).filter((dish) => {
    if (dish.group_compatible === false) {
      return false;
    }
    if (
      !isDietCompatible(diet, {
        vegType: dish.veg_type as VegType,
        jainFriendly: Boolean(dish.jain_friendly),
      })
    ) {
      return false;
    }
    if (
      findAllergenConflicts(
        allergens,
        dish.allergens,
        dish.may_contain_allergens ?? [],
        Boolean(dish.shared_equipment),
        dish.name,
        dish.ingredient_list ?? []
      ).length > 0
    ) {
      return false;
    }
    return true;
  });

  const hiddenCount = (data.menu || []).length - visibleMenu.length;

  return (
    <div className="min-h-screen bg-[#FAF6F0] text-[#1C1917]">
      <header className="border-b border-[#EADFD0] bg-[#FFFDF9] px-4 py-3 shadow-2xs">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <TwiggyLogo size="sm" />
            <div>
              <h1 className="font-display text-base font-bold text-[#1C1917]">
                {data.group_order.hostName}&apos;s Group Order (
                {data.group_order.city})
              </h1>
              <p className="text-[11px] text-[#57534E]">
                Status:{" "}
                <strong className="text-[#1B4D3E]">
                  {data.group_order.status}
                </strong>
                {data.group_order.deadlineAt
                  ? ` • Deadline ${new Date(data.group_order.deadlineAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                  : ""}
              </p>
            </div>
          </div>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#EADFD0] bg-white px-3 py-1.5 text-xs font-semibold text-[#1C1917] hover:bg-[#FAF6F0] transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-[#E85A1B]" />
            Genie App
          </Link>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl grid-cols-1 gap-6 p-4 sm:p-6 md:grid-cols-12">
        <section className="md:col-span-7 space-y-4">
          {/* Participant Identity & Diet Card */}
          <div className="rounded-2xl border border-[#EADFD0] bg-[#FFFDF9] p-4 shadow-2xs space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#44403C]">
                  Your name
                </label>
                <input
                  type="text"
                  value={friendName}
                  onChange={(e) => setFriendName(e.target.value)}
                  placeholder="e.g. Riya"
                  className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#44403C]">
                  Your diet (kept private)
                </label>
                <select
                  value={diet}
                  onChange={(e) =>
                    setDiet(
                      e.target.value as "veg" | "jain" | "eggetarian" | "nonveg"
                    )
                  }
                  className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-2.5 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                >
                  <option value="veg">Veg</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-Veg</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#44403C]">
                Your allergens (enforced on your items &amp; hidden from others)
              </label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {ALLERGENS.map((item) => {
                  const active = allergens.includes(item);
                  return (
                    <button
                      key={item}
                      type="button"
                      onClick={() => toggleAllergen(item)}
                      className={`rounded-full border px-3 py-0.5 text-xs font-semibold capitalize transition-colors ${
                        active
                          ? "border-[#E85A1B] bg-[#FFF2EB] text-[#C9460E]"
                          : "border-[#EADFD0] bg-white text-[#57534E] hover:bg-[#FAF6F0]"
                      }`}
                    >
                      {item.replace("_", " ")}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          {!data.selected_restaurant ? (
            <div className="rounded-2xl border border-[#EADFD0] bg-[#FFFDF9] p-4 shadow-2xs space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-sm font-bold text-[#1C1917]">
                  {data.group_order.isHost
                    ? `Pick an open restaurant in ${data.group_order.city}`
                    : `Waiting for ${data.group_order.hostName} (host) to pick a kitchen`}
                </h2>
                {data.group_order.isHost && data.open_restaurants.length > 0 && (
                  <div className="relative w-full sm:w-56">
                    <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#8A8178]" />
                    <input
                      type="text"
                      value={restaurantFilter}
                      onChange={(e) => setRestaurantFilter(e.target.value)}
                      placeholder="Filter hotels or cuisine..."
                      className="w-full rounded-xl border border-[#DFD2C0] bg-white pl-8 pr-2.5 py-1.5 text-xs focus:border-[#E85A1B] focus:outline-none"
                    />
                  </div>
                )}
              </div>
              {data.group_order.isHost && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {filteredRestaurants.map((rest) => (
                    <button
                      key={rest.id}
                      type="button"
                      disabled={busy}
                      onClick={() => selectRestaurant(rest.id)}
                      className="group overflow-hidden rounded-2xl border border-[#EADFD0] bg-white text-left hover:border-[#E85A1B] hover:shadow-sm transition-all"
                    >
                      <div className="relative h-24 w-full overflow-hidden bg-[#F5EDE1]">
                        <img
                          src={getRestaurantImageUrl(rest.cuisine, rest.name)}
                          alt={rest.name}
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
                        <span className="absolute bottom-2 left-2.5 rounded-full bg-white/95 px-2 py-0.5 text-[10px] font-bold text-[#1C1917]">
                          ★ {rest.rating}
                        </span>
                      </div>
                      <div className="p-3">
                        <div className="text-xs font-bold text-[#1C1917]">
                          {rest.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#57534E]">
                          {rest.cuisine}
                        </div>
                      </div>
                    </button>
                  ))}
                  {filteredRestaurants.length === 0 && (
                    <p className="col-span-2 py-4 text-center text-xs text-[#8A8178]">
                      No matching open restaurants found.
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-[#EADFD0] bg-[#FFFDF9] shadow-2xs">
              <div className="relative h-28 w-full bg-[#F5EDE1]">
                <img
                  src={getRestaurantImageUrl(
                    data.selected_restaurant.cuisine,
                    data.selected_restaurant.name
                  )}
                  alt={data.selected_restaurant.name}
                  className="h-full w-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
                <div className="absolute top-3 left-3">
                  {data.group_order.isHost &&
                    data.group_order.status === "OPEN" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (data.items.length > 0) {
                            setConfirmSwitch(true);
                          } else {
                            backToRestaurantList(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-xl bg-white/95 px-2.5 py-1 text-[11px] font-bold text-[#1C1917] shadow-xs hover:bg-[#FFF2EB] hover:text-[#C9460E] transition-colors"
                      >
                        <ArrowLeft className="h-3 w-3" />
                        Back to Hotel List
                      </button>
                    )}
                </div>
                <div className="absolute bottom-3 left-3 right-3 flex items-end justify-between gap-2 text-white">
                  <div>
                    <h2 className="font-display text-base font-bold">
                      {data.selected_restaurant.name}
                    </h2>
                    <p className="text-[11px] text-white/90">
                      {data.selected_restaurant.cuisine} • ★{" "}
                      {data.selected_restaurant.rating} •{" "}
                      {data.selected_restaurant.open_hours}
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#1B4D3E] px-2.5 py-0.5 text-[10.5px] font-bold text-white shadow-xs">
                    <ShieldCheck className="h-3 w-3" />
                    {data.compatibility.compatible_dish_count} safe dishes
                  </span>
                </div>
              </div>

              <div className="p-4 space-y-3">
                {confirmSwitch && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 space-y-2">
                    <p>
                      Going back to the hotel list will clear the{" "}
                      {data.items.length} item(s) currently in your Group Bag.
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => backToRestaurantList(true)}
                        className="rounded-lg bg-[#E85A1B] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#C9460E]"
                      >
                        Clear Bag &amp; Switch Hotel
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmSwitch(false)}
                        className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-amber-950"
                      >
                        Keep {data.selected_restaurant.name}
                      </button>
                    </div>
                  </div>
                )}

                {hiddenCount > 0 && (
                  <p className="text-[11px] font-medium text-[#57534E]">
                    Showing {visibleMenu.length} dish(es) matching your {diet} diet
                    {allergens.length > 0
                      ? ` & blocked allergens (${allergens.join(", ")})`
                      : ""}{" "}
                    and group compatibility rules. {hiddenCount} dish(es) hidden for dietary, allergen, or shared-equipment safety.
                  </p>
                )}

                <div className="space-y-2">
                  {pendingGroupAck && (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 space-y-2">
                      <p className="font-medium leading-snug">
                        {pendingGroupAck.message}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => addItem(pendingGroupAck.dishId, true)}
                          className="rounded-lg bg-amber-800 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-amber-900"
                        >
                          Acknowledge Risk &amp; Add
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingGroupAck(null)}
                          className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-amber-900"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                  {visibleMenu.map((dish) => (
                    <div
                      key={dish.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-[#EADFD0] bg-white p-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <img
                          src={getDishImageUrl(
                            dish.name,
                            data.selected_restaurant?.cuisine
                          )}
                          alt={dish.name}
                          loading="lazy"
                          className="h-14 w-14 shrink-0 rounded-xl object-cover border border-[#EADFD0]"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-bold text-[#1C1917]">
                              {dish.name}
                            </span>
                            {dish.jain_friendly && (
                              <span className="rounded-full bg-[#EAF3EF] px-2 py-0.5 text-[10px] font-semibold text-[#1B4D3E]">
                                Jain
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#57534E]">
                            <span className="font-bold text-[#1C1917]">
                              ₹{dish.price}
                            </span>
                            <span className="inline-flex items-center gap-0.5">
                              <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                              {dish.rating}
                            </span>
                            <span className="inline-flex items-center gap-0.5">
                              <Flame className="h-3 w-3 text-[#E85A1B]" />
                              {dish.spice_level === 0
                                ? "Non-spicy"
                                : `Spice ${dish.spice_level}/5`}
                            </span>
                            {dish.allergens.length > 0 && (
                              <span className="text-[10px] text-amber-800">
                                • Contains: {dish.allergens.join(", ")}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy || data.group_order.status !== "OPEN"}
                        onClick={() => addItem(dish.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#E85A1B] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#C9460E] disabled:opacity-50 transition-colors"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add
                      </button>
                    </div>
                  ))}
                  {visibleMenu.length === 0 && (
                    <p className="py-6 text-center text-xs text-[#8A8178]">
                      No dishes at this restaurant match your diet or allergen
                      restrictions.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>

        <section className="md:col-span-5 space-y-4">
          <div className="rounded-2xl border border-[#EADFD0] bg-[#FFFDF9] p-4 shadow-2xs space-y-3">
            <div className="flex items-center justify-between border-b border-[#EADFD0] pb-2.5">
              <div className="flex items-center gap-2 font-display text-sm font-bold text-[#1C1917]">
                <Users className="h-4 w-4 text-[#E85A1B]" />
                <span>Group Bag</span>
              </div>
              <span className="rounded-full bg-[#EAF3EF] px-2.5 py-0.5 text-xs font-bold text-[#1B4D3E]">
                Items Total: ₹{data.subtotal_amount}
              </span>
            </div>

            {data.items.length === 0 ? (
              <p className="py-4 text-center text-xs text-[#8A8178]">
                No dishes added yet. Enter your name, diet, and allergens to add
                an item.
              </p>
            ) : (
              <div className="divide-y divide-[#F0E7DA]">
                {data.items.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between py-2.5 text-xs"
                  >
                    <div>
                      <div className="font-bold text-[#1C1917]">
                        {item.dish_name} × {item.quantity}
                      </div>
                      <div className="text-[11px] text-[#57534E]">
                        Added by {item.contributor_name} • {item.veg_type}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-[#1C1917]">
                        ₹{item.unit_price * item.quantity}
                      </span>
                      {item.can_remove && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => removeItem(item.id)}
                          aria-label={`Remove ${item.dish_name}`}
                          className="rounded-lg p-1 text-rose-600 hover:bg-rose-50 transition-colors"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

export default function GroupOrderPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#FAF6F0] p-12 text-center text-sm text-[#57534E]">
          Loading group order...
        </div>
      }
    >
      <GroupOrderInner />
    </Suspense>
  );
}

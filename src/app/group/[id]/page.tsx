"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Users, Plus, UtensilsCrossed, ArrowLeft, ShieldCheck, Search } from "lucide-react";
import type { VegType } from "@/db/schema";
import { findAllergenConflicts, isDietCompatible } from "@/lib/guardrails";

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
    host_diet: string;
    combined_allergens: string[];
    compatible_dish_count: number;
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
    price: number;
    rating: number;
  }[];
  items: {
    id: string;
    contributor_name: string;
    participant_diet: string;
    participant_allergens: string[];
    dish_id: string;
    dish_name: string;
    unit_price: number;
    veg_type: string;
    quantity: number;
  }[];
  subtotal_amount: number;
}

export default function GroupOrderPage() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const groupId = params.id;
  const inviteToken = searchParams.get("token") || "";

  const [data, setData] = useState<GroupPayload | null>(null);
  const [friendName, setFriendName] = useState("");
  const [diet, setDiet] = useState<"veg" | "jain" | "eggetarian" | "nonveg">("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [restaurantFilter, setRestaurantFilter] = useState("");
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

  async function addItem(dishId: string) {
    if (!friendName.trim()) {
      setError("Please enter your name first before adding dishes.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/group-orders/${encodeURIComponent(groupId)}/items`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token: inviteToken,
            contributor_name: friendName.trim(),
            participant_diet: diet,
            participant_allergens: allergens,
            dish_id: dishId,
            quantity: 1,
          }),
        }
      );
      if (!res.ok) {
        const d = await res.json();
        setError(d.error || "Could not add dish.");
        return;
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (error && !data) {
    return (
      <div className="mx-auto max-w-lg p-8 text-center">
        <p className="text-sm text-rose-600">{error}</p>
        <Link
          href="/"
          className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-orange-600 hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Twiggy Genie
        </Link>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="p-8 text-center text-sm text-slate-500">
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
    if (
      !isDietCompatible(diet, {
        vegType: dish.veg_type as VegType,
        jainFriendly: Boolean(dish.jain_friendly),
      })
    ) {
      return false;
    }
    if (findAllergenConflicts(allergens, dish.allergens).length > 0) {
      return false;
    }
    return true;
  });

  const hiddenCount = (data.menu || []).length - visibleMenu.length;

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white px-4 py-3">
        <div className="mx-auto flex max-w-5xl items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-600 text-white">
              <UtensilsCrossed className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-bold text-slate-900">
                {data.group_order.hostName}&apos;s Group Order ({data.group_order.city})
              </h1>
              <p className="text-[11px] text-slate-500">
                Status: {data.group_order.status}
                {data.group_order.deadlineAt
                  ? ` • Deadline ${new Date(data.group_order.deadlineAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                  : ""}
              </p>
            </div>
          </div>
          <Link
            href="/"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Genie App
          </Link>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl grid-cols-1 gap-6 p-4 md:grid-cols-12">
        <section className="md:col-span-7 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Your name
                </label>
                <input
                  type="text"
                  value={friendName}
                  onChange={(e) => setFriendName(e.target.value)}
                  placeholder="e.g. Riya"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm focus:border-orange-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Your diet
                </label>
                <select
                  value={diet}
                  onChange={(e) =>
                    setDiet(
                      e.target.value as "veg" | "jain" | "eggetarian" | "nonveg"
                    )
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
                >
                  <option value="veg">Veg</option>
                  <option value="jain">Jain</option>
                  <option value="eggetarian">Eggetarian</option>
                  <option value="nonveg">Non-Veg</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Your allergens (enforced on your items)
              </label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {ALLERGENS.map((item) => {
                  const active = allergens.includes(item);
                  return (
                    <button
                      key={item}
                      type="button"
                      onClick={() => toggleAllergen(item)}
                      className={`rounded-full border px-2.5 py-0.5 text-xs capitalize ${
                        active
                          ? "border-orange-600 bg-orange-50 text-orange-700 font-medium"
                          : "border-slate-200 text-slate-600"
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
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          {!data.selected_restaurant ? (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  {data.group_order.isHost
                    ? `Pick an open restaurant in ${data.group_order.city}`
                    : `Waiting for ${data.group_order.hostName} (host) to select a restaurant`}
                </h2>
                {data.group_order.isHost && data.open_restaurants.length > 0 && (
                  <div className="relative w-full sm:w-56">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="text"
                      value={restaurantFilter}
                      onChange={(e) => setRestaurantFilter(e.target.value)}
                      placeholder="Filter hotels or cuisine..."
                      className="w-full rounded-lg border border-slate-200 pl-8 pr-2.5 py-1 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </div>
                )}
              </div>
              {data.group_order.isHost && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {filteredRestaurants.map((rest) => (
                    <button
                      key={rest.id}
                      type="button"
                      disabled={busy}
                      onClick={() => selectRestaurant(rest.id)}
                      className="rounded-lg border border-slate-200 p-3 text-left hover:border-orange-400 hover:bg-orange-50/40 transition-colors"
                    >
                      <div className="text-xs font-semibold text-slate-900">
                        {rest.name}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500">
                        {rest.cuisine} • ★ {rest.rating}
                      </div>
                    </button>
                  ))}
                  {filteredRestaurants.length === 0 && (
                    <p className="col-span-2 py-4 text-center text-xs text-slate-400">
                      No matching open restaurants found.
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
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
                        className="mb-1.5 inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                      >
                        <ArrowLeft className="h-3 w-3" />
                        Back to Hotel List
                      </button>
                    )}
                  <h2 className="text-sm font-bold text-slate-900">
                    {data.selected_restaurant.name}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {data.selected_restaurant.cuisine} • ★{" "}
                    {data.selected_restaurant.rating} •{" "}
                    {data.selected_restaurant.open_hours}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 border border-emerald-200">
                  <ShieldCheck className="h-3 w-3" />
                  {data.compatibility.compatible_dish_count} group-safe dishes
                </span>
              </div>
              {confirmSwitch && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-2">
                  <p>
                    Going back to the hotel list will clear the{" "}
                    {data.items.length} item(s) currently in your Group Bag.
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => backToRestaurantList(true)}
                      className="rounded-md bg-orange-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                    >
                      Clear Bag &amp; Switch Hotel
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmSwitch(false)}
                      className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                    >
                      Keep {data.selected_restaurant.name}
                    </button>
                  </div>
                </div>
              )}
              {hiddenCount > 0 && (
                <p className="text-[11px] text-slate-500">
                  Showing {visibleMenu.length} dish(es) matching your {diet} diet
                  {allergens.length > 0
                    ? ` & blocked allergens (${allergens.join(", ")})`
                    : ""}
                  . {hiddenCount} dish(es) hidden.
                </p>
              )}
              <div className="divide-y divide-slate-100">
                {visibleMenu.map((dish) => (
                  <div
                    key={dish.id}
                    className="flex items-center justify-between gap-3 py-2.5"
                  >
                    <div>
                      <div className="text-xs font-semibold text-slate-900">
                        {dish.name}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        ₹{dish.price} • {dish.veg_type} • spice {dish.spice_level}/5
                        {dish.allergens.length > 0
                          ? ` • allergens: ${dish.allergens.join(", ")}`
                          : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy || data.group_order.status !== "OPEN"}
                      onClick={() => addItem(dish.id)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-orange-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add
                    </button>
                  </div>
                ))}
                {visibleMenu.length === 0 && (
                  <p className="py-4 text-center text-xs text-slate-400">
                    No dishes at this restaurant match your selected diet or allergen settings.
                  </p>
                )}
              </div>
            </div>
          )}
        </section>

        <section className="md:col-span-5 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <Users className="h-4 w-4 text-orange-600" />
                <span>Group Bag</span>
              </div>
              <span className="text-xs font-semibold text-slate-700">
                Items Total: ₹{data.subtotal_amount}
              </span>
            </div>

            {data.items.length === 0 ? (
              <p className="text-xs text-slate-400">
                No dishes added yet. Enter your name, diet, and allergens to add
                an item.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {data.items.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between py-2 text-xs"
                  >
                    <div>
                      <div className="font-medium text-slate-900">
                        {item.dish_name} × {item.quantity}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {item.contributor_name} ({item.participant_diet}
                        {item.participant_allergens.length > 0
                          ? `, no ${item.participant_allergens.join(", ")}`
                          : ""}
                        )
                      </div>
                    </div>
                    <span className="font-semibold text-slate-800">
                      ₹{item.unit_price * item.quantity}
                    </span>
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

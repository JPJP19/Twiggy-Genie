"use client";

import { useEffect, useState } from "react";
import {
  ShoppingBag,
  Trash2,
  Plus,
  Minus,
  Clock,
  ShieldAlert,
  CheckCircle2,
  RefreshCw,
  Users,
  Copy,
  Check,
  RotateCcw,
  Share2,
} from "lucide-react";
import { LiveOrderCard } from "./LiveOrderCard";

export interface CartData {
  restaurant: {
    id: string;
    name: string;
    city: string;
    is_open: boolean;
  } | null;
  items: {
    dish_id: string;
    name: string;
    veg_type: "veg" | "egg" | "nonveg";
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    unit_price: number;
    quantity: number;
    line_total: number;
  }[];
  item_count: number;
  subtotal_amount: number;
  delivery_fee: number;
  platform_fee: number;
  gst_amount: number;
  discount_amount: number;
  total_amount: number;
  eta_minutes: number;
  user_budget: number;
  over_budget: boolean;
  requires_high_value_confirm: boolean;
}

export interface OrderSummary {
  order_id: string;
  status: string;
  restaurant_name: string;
  total_amount: number;
  eta_minutes: number;
  placed_at: string;
  items: { dish_id: string; name: string; quantity: number; unit_price: number }[];
}

export function CartSidebar({
  cart,
  orders,
  onCartUpdated,
  onOrderPlaced,
  onRefresh,
}: {
  cart: CartData;
  orders: OrderSummary[];
  onCartUpdated: (next: CartData) => void;
  onOrderPlaced: () => void;
  onRefresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [previewConfId, setPreviewConfId] = useState<string | null>(null);
  const [highValueAck, setHighValueAck] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [groupSharePath, setGroupSharePath] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [copiedGroup, setCopiedGroup] = useState(false);
  const [splitOrderId, setSplitOrderId] = useState<string | null>(null);
  const [splitFriends, setSplitFriends] = useState<
    { name: string; amount: string }[]
  >([{ name: "", amount: "" }]);
  const [addFriendOrderId, setAddFriendOrderId] = useState<string | null>(null);
  const [addFriendName, setAddFriendName] = useState("");
  const [addFriendAmount, setAddFriendAmount] = useState("");
  const [splitLinksByOrder, setSplitLinksByOrder] = useState<
    Record<
      string,
      {
        id: string;
        sharePath: string;
        paidFriends: number;
        totalFriends: number;
        hostAmount: number;
      }
    >
  >({});
  const [copiedSplitId, setCopiedSplitId] = useState<string | null>(null);

  const summarizeShares = (
    shares: { name: string; amount: number; paid: boolean }[]
  ) => {
    const hostShare = shares.find((s) => s.name.endsWith("(Host)"));
    const friendShares = shares.filter((s) => !s.name.endsWith("(Host)"));
    return {
      paidFriends: friendShares.filter((s) => s.paid).length,
      totalFriends: friendShares.length,
      hostAmount: hostShare?.amount ?? 0,
    };
  };

  useEffect(() => {
    let active = true;
    fetch("/api/split-links")
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            split_links?: {
              id: string;
              order_id: string;
              share_path: string;
              shares: { name: string; amount: number; paid: boolean }[];
            }[];
          } | null
        ) => {
          if (!active || !data?.split_links) return;
          const next: typeof splitLinksByOrder = {};
          for (const link of data.split_links) {
            next[link.order_id] = {
              id: link.id,
              sharePath: link.share_path,
              ...summarizeShares(link.shares || []),
            };
          }
          setSplitLinksByOrder(next);
        }
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [orders.length]);

  async function createSplitPayLink(orderId: string) {
    if (splitLinksByOrder[orderId]) {
      setNotice(
        "A split payment link already exists for this order. Use + Add Friend on the existing link."
      );
      setSplitOrderId(null);
      return;
    }

    const nonEmptyRows = splitFriends.filter((f) => f.name.trim().length > 0);
    if (nonEmptyRows.length === 0) {
      setNotice("Enter at least one friend's name to create a payment link.");
      return;
    }

    const hasCustom = nonEmptyRows.some((f) => Number(f.amount) > 0);
    let friends: { name: string; amount?: number }[] = [];

    if (hasCustom) {
      if (nonEmptyRows.some((f) => !(Number(f.amount) > 0))) {
        setNotice(
          "Enter an amount for every friend when using custom shares, or leave all blank for an equal split."
        );
        return;
      }
      friends = nonEmptyRows.map((f) => ({
        name: f.name.trim(),
        amount: Math.round(Number(f.amount)),
      }));
    } else {
      friends = nonEmptyRows
        .flatMap((f) => f.name.split(","))
        .map((n) => n.trim())
        .filter(Boolean)
        .map((name) => ({ name }));
    }

    if (friends.length === 0 || friends.length > 15) {
      setNotice("Add between 1 and 15 friends.");
      return;
    }

    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/split-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order_id: orderId, friends, include_host: true }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 409 && data.existing_share_path && data.split_link) {
          setSplitLinksByOrder((prev) => ({
            ...prev,
            [orderId]: {
              id: data.split_link.id,
              sharePath: data.existing_share_path,
              ...summarizeShares(data.split_link.shares || []),
            },
          }));
          setSplitOrderId(null);
        }
        setNotice(data.error || "Could not create split payment link.");
        return;
      }
      setSplitLinksByOrder((prev) => ({
        ...prev,
        [orderId]: {
          id: data.split_link.id,
          sharePath: data.share_path,
          ...summarizeShares(data.split_link.shares || []),
        },
      }));
      setSplitOrderId(null);
      setSplitFriends([{ name: "", amount: "" }]);
    } finally {
      setBusy(false);
    }
  }

  async function addFriendToExistingSplit(orderId: string) {
    const existing = splitLinksByOrder[orderId];
    if (!existing) return;

    const names = addFriendName
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (names.length === 0) {
      setNotice("Enter the friend's name to add.");
      return;
    }
    const amt = Number(addFriendAmount);
    if (names.length > 1 && amt > 0) {
      setNotice("Leave amount blank when adding multiple friends at once.");
      return;
    }

    const friends = names.map((name) => ({
      name,
      ...(names.length === 1 && amt > 0 ? { amount: Math.round(amt) } : {}),
    }));

    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/split-links/${encodeURIComponent(existing.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ friends }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setNotice(data.error || "Could not add friend to split link.");
        return;
      }
      setSplitLinksByOrder((prev) => ({
        ...prev,
        [orderId]: {
          id: existing.id,
          sharePath: data.share_path || existing.sharePath,
          ...summarizeShares(data.shares || []),
        },
      }));
      setAddFriendOrderId(null);
      setAddFriendName("");
      setAddFriendAmount("");
    } finally {
      setBusy(false);
    }
  }

  async function startGroupOrder() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/group-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          restaurant_id: cart.restaurant?.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setNotice(data.error || "Could not start group order.");
        return;
      }
      setGroupId(data.group_order.id);
      setGroupSharePath(data.share_path);
      setCopiedGroup(false);
    } finally {
      setBusy(false);
    }
  }

  async function pullGroupOrder() {
    if (!groupId) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/group-orders/${encodeURIComponent(groupId)}/checkout`,
        { method: "POST" }
      );
      const data = await res.json();
      if (!res.ok) {
        setNotice(data.error || "Could not import group items.");
        return;
      }
      onCartUpdated(data.cart);
      if (data.skipped && data.skipped.length > 0) {
        setNotice(
          `Imported group order; skipped ${data.skipped.length} item(s) blocked by your diet/allergen profile.`
        );
      }
      setGroupSharePath(null);
      setGroupId(null);
    } finally {
      setBusy(false);
    }
  }

  async function updateQty(dishId: string, quantity: number) {
    setBusy(true);
    setNotice(null);
    setPreviewConfId(null);
    setHighValueAck(false);
    try {
      const res = await fetch("/api/cart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dish_id: dishId, quantity, mode: "set" }),
      });
      const data = await res.json();
      if (res.ok) {
        onCartUpdated(data);
      } else {
        setNotice(data.message || "Could not update cart.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function clearAll() {
    setBusy(true);
    setNotice(null);
    setPreviewConfId(null);
    try {
      const res = await fetch("/api/cart", { method: "DELETE" });
      if (res.ok) {
        onCartUpdated(await res.json());
      }
    } finally {
      setBusy(false);
    }
  }

  async function handlePreview() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/orders/preview", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setNotice(data.message || "Preview failed.");
        return;
      }
      setPreviewConfId(data.confirmation_id);
      setHighValueAck(false);
    } finally {
      setBusy(false);
    }
  }

  async function handlePlaceOrder() {
    if (!previewConfId) return;
    setBusy(true);
    setNotice(null);
    try {
      if (cart.requires_high_value_confirm) {
        if (!highValueAck) {
          setNotice("Please confirm the high-value total above ₹2,000.");
          return;
        }
        const approveRes = await fetch(
          `/api/orders/preview/${encodeURIComponent(previewConfId)}/approve`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ expected_total: cart.total_amount }),
          }
        );
        if (!approveRes.ok) {
          const d = await approveRes.json().catch(() => ({}));
          setNotice(d.message || "Could not record high-value consent.");
          return;
        }
      }

      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmation_id: previewConfId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setNotice(data.message || "Order could not be placed.");
        return;
      }
      setPreviewConfId(null);
      setHighValueAck(false);
      onOrderPlaced();
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelOrder(orderId: string) {
    setBusy(true);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        onRefresh();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleReorder(orderId: string) {
    setBusy(true);
    setNotice(null);
    setPreviewConfId(null);
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(orderId)}/reorder`,
        { method: "POST" }
      );
      const data = await res.json();
      if (!res.ok) {
        setNotice(data.error || "Could not reorder.");
        return;
      }
      onCartUpdated(data.cart);
      if (data.skipped && data.skipped.length > 0) {
        setNotice(
          `Skipped ${data.skipped.length} item(s) blocked by current profile/restaurant rules.`
        );
      }
    } finally {
      setBusy(false);
    }
  }

  const activeOrders = orders.filter(
    (o) => o.status !== "DELIVERED" && o.status !== "CANCELLED"
  );

  return (
    <aside className="flex h-full flex-col border-l border-slate-200 bg-white">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-orange-600" />
          <h2 className="text-sm font-semibold text-slate-900">Live Cart</h2>
          {cart.item_count > 0 && (
            <span className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-semibold text-orange-700">
              {cart.item_count}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onRefresh}
            title="Refresh cart and orders"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          {cart.items.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={clearAll}
              title="Clear cart"
              className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {cart.items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-6 text-center">
            <ShoppingBag className="mx-auto h-7 w-7 text-slate-300" />
            <p className="mt-2 text-xs font-medium text-slate-600">
              Your cart is empty
            </p>
            <p className="mt-1 text-[11px] text-slate-400">
              Ask Genie to search dishes or add items here.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {cart.restaurant && (
              <div className="rounded-lg bg-slate-50 px-3 py-2 border border-slate-200/80">
                <div className="text-xs font-semibold text-slate-900">
                  {cart.restaurant.name}
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-500">
                  <span>{cart.restaurant.city}</span>
                  <span>•</span>
                  <span className="flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    ETA {cart.eta_minutes} min
                  </span>
                </div>
              </div>
            )}

            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
              {cart.items.map((item) => (
                <div
                  key={item.dish_id}
                  className="flex items-center justify-between gap-2 p-2.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`inline-block h-2.5 w-2.5 shrink-0 rounded-xs border ${
                          item.veg_type === "veg"
                            ? "border-emerald-600 bg-emerald-500"
                            : item.veg_type === "egg"
                              ? "border-amber-600 bg-amber-500"
                              : "border-rose-600 bg-rose-500"
                        }`}
                      />
                      <span className="truncate text-xs font-medium text-slate-900">
                        {item.name}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      ₹{item.unit_price} × {item.quantity} = ₹{item.line_total}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-1 py-0.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => updateQty(item.dish_id, item.quantity - 1)}
                      className="rounded p-1 text-slate-600 hover:bg-white"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <span className="w-5 text-center text-xs font-semibold text-slate-800">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => updateQty(item.dish_id, item.quantity + 1)}
                      className="rounded p-1 text-slate-600 hover:bg-white"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {cart.over_budget && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Cart total (₹{cart.total_amount}) is above your default budget
                  (₹{cart.user_budget}).
                </span>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
              <div className="space-y-1 text-[11px] text-slate-600">
                <div className="flex justify-between">
                  <span>Item subtotal</span>
                  <span>₹{cart.subtotal_amount}</span>
                </div>
                <div className="flex justify-between">
                  <span>Delivery fee</span>
                  <span>{cart.delivery_fee === 0 ? "Free" : `₹${cart.delivery_fee}`}</span>
                </div>
                <div className="flex justify-between">
                  <span>Platform fee + GST (5%)</span>
                  <span>₹{cart.platform_fee + cart.gst_amount}</span>
                </div>
                {cart.discount_amount > 0 && (
                  <div className="flex justify-between text-emerald-700 font-medium">
                    <span>Twiggy saver discount</span>
                    <span>-₹{cart.discount_amount}</span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between border-t border-slate-200 pt-2 text-sm font-bold text-slate-900">
                <span>Total Payable</span>
                <span>₹{cart.total_amount}</span>
              </div>

              {!previewConfId ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePreview}
                  className="w-full rounded-lg bg-slate-900 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  Preview Order
                </button>
              ) : (
                <div className="space-y-2 border-t border-slate-200 pt-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Order summary verified — ready to place</span>
                  </div>

                  {cart.requires_high_value_confirm && (
                    <label className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={highValueAck}
                        onChange={(e) => setHighValueAck(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>
                        Confirm high-value order above ₹2,000 (₹
                        {cart.total_amount})
                      </span>
                    </label>
                  )}

                  <button
                    type="button"
                    disabled={
                      busy ||
                      (cart.requires_high_value_confirm && !highValueAck)
                    }
                    onClick={handlePlaceOrder}
                    className="w-full rounded-lg bg-orange-600 py-2 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                  >
                    Confirm & Place Order
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {notice && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {notice}
          </div>
        )}

        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
              <Users className="h-3.5 w-3.5 text-orange-600" />
              <span>Group Order</span>
            </div>
            {!groupSharePath && (
              <button
                type="button"
                disabled={busy}
                onClick={startGroupOrder}
                className="rounded-md bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 border border-slate-200 hover:bg-slate-100"
              >
                Create Link
              </button>
            )}
          </div>
          {groupSharePath ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                <a
                  href={groupSharePath}
                  target="_blank"
                  rel="noreferrer"
                  className="truncate font-mono text-[11px] text-orange-600 hover:underline"
                >
                  {groupSharePath}
                </a>
                <button
                  type="button"
                  onClick={() => {
                    const full = `${window.location.origin}${groupSharePath}`;
                    navigator.clipboard.writeText(full);
                    setCopiedGroup(true);
                    setTimeout(() => setCopiedGroup(false), 2000);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600"
                >
                  {copiedGroup ? (
                    <Check className="h-3 w-3 text-emerald-600" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={pullGroupOrder}
                className="w-full rounded-lg bg-slate-900 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800"
              >
                Pull Friends&apos; Items Into Cart
              </button>
            </div>
          ) : (
            <p className="text-[11px] text-slate-500">
              Share a link so friends can add dishes to one bag.
            </p>
          )}
        </div>

        {activeOrders.length > 0 && (
          <div className="border-t border-slate-200 pt-4 space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-orange-600">
              Active Order Tracking
            </h3>
            {activeOrders.map((order) => (
              <div key={order.order_id} className="space-y-1.5">
                <LiveOrderCard
                  orderId={order.order_id}
                  initialStatus={order.status}
                  restaurantName={order.restaurant_name}
                  totalAmount={order.total_amount}
                  etaMinutes={order.eta_minutes}
                  onStatusChange={onRefresh}
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleCancelOrder(order.order_id)}
                  className="text-[11px] font-medium text-rose-600 hover:underline pl-1"
                >
                  Cancel {order.order_id}
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="border-t border-slate-200 pt-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Order History
          </h3>
          {orders.length === 0 ? (
            <p className="mt-2 text-xs text-slate-400">No orders placed yet.</p>
          ) : (
            <div className="mt-2.5 space-y-2">
              {orders.map((order) => {
                const canCancel =
                  order.status !== "DELIVERED" && order.status !== "CANCELLED";
                return (
                  <div
                    key={order.order_id}
                    className="rounded-lg border border-slate-200 p-2.5 text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        {order.order_id}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          order.status === "CANCELLED"
                            ? "bg-rose-100 text-rose-700"
                            : order.status === "DELIVERED"
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-orange-100 text-orange-700"
                        }`}
                      >
                        {order.status.replace(/_/g, " ")}
                      </span>
                    </div>
                    <div className="text-[11px] font-medium text-slate-700">
                      {order.restaurant_name} • ₹{order.total_amount}
                    </div>
                    {order.items.length > 0 && (
                      <div className="text-[11px] text-slate-500">
                        {order.items
                          .map((i) => `${i.quantity}× ${i.name}`)
                          .join(", ")}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-3 pt-0.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReorder(order.order_id)}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-orange-600 hover:underline"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reorder
                      </button>
                      {order.status !== "CANCELLED" &&
                        (splitLinksByOrder[order.order_id] ? (
                          <>
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" />
                              {`Pay Link (${splitLinksByOrder[order.order_id].paidFriends}/${splitLinksByOrder[order.order_id].totalFriends} paid)`}
                            </span>
                            {splitLinksByOrder[order.order_id].hostAmount > 0 &&
                              splitLinksByOrder[order.order_id].totalFriends <
                                15 && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    setAddFriendOrderId(
                                      addFriendOrderId === order.order_id
                                        ? null
                                        : order.order_id
                                    )
                                  }
                                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-orange-600 hover:underline"
                                >
                                  <Plus className="h-3 w-3" />
                                  Add Friend
                                </button>
                              )}
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setSplitOrderId(
                                splitOrderId === order.order_id
                                  ? null
                                  : order.order_id
                              );
                              setSplitFriends([{ name: "", amount: "" }]);
                            }}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-700 hover:underline"
                          >
                            <Share2 className="h-3 w-3" />
                            Send Pay Link
                          </button>
                        ))}
                      {canCancel && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleCancelOrder(order.order_id)}
                          className="text-[11px] font-medium text-rose-600 hover:underline"
                        >
                          Cancel order
                        </button>
                      )}
                    </div>

                    {splitOrderId === order.order_id &&
                      !splitLinksByOrder[order.order_id] && (
                        <div className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
                          <div className="space-y-1.5">
                            {splitFriends.map((friend, idx) => (
                              <div key={idx} className="flex items-center gap-1">
                                <input
                                  type="text"
                                  value={friend.name}
                                  onChange={(e) => {
                                    const next = [...splitFriends];
                                    next[idx] = {
                                      ...next[idx],
                                      name: e.target.value,
                                    };
                                    setSplitFriends(next);
                                  }}
                                  placeholder={
                                    idx === 0
                                      ? "Friend name (or Tom, Riya)"
                                      : `Friend ${idx + 1} name`
                                  }
                                  className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                                />
                                <input
                                  type="number"
                                  min={1}
                                  value={friend.amount}
                                  onChange={(e) => {
                                    const next = [...splitFriends];
                                    next[idx] = {
                                      ...next[idx],
                                      amount: e.target.value,
                                    };
                                    setSplitFriends(next);
                                  }}
                                  placeholder="₹ auto"
                                  className="w-16 rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px]"
                                />
                                {splitFriends.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setSplitFriends(
                                        splitFriends.filter((_, i) => i !== idx)
                                      )
                                    }
                                    className="px-1 text-xs text-slate-400 hover:text-rose-600"
                                    title="Remove friend"
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                          <div className="flex items-center justify-between text-[10px] text-slate-500">
                            <button
                              type="button"
                              disabled={splitFriends.length >= 15}
                              onClick={() =>
                                setSplitFriends([
                                  ...splitFriends,
                                  { name: "", amount: "" },
                                ])
                              }
                              className="inline-flex items-center gap-0.5 font-semibold text-orange-600 hover:underline disabled:opacity-40"
                            >
                              <Plus className="h-3 w-3" />
                              Add another friend
                            </button>
                            <span>
                              {splitFriends.some((f) => Number(f.amount) > 0)
                                ? `Your share: ₹${Math.max(
                                    0,
                                    order.total_amount -
                                      splitFriends.reduce(
                                        (s, f) =>
                                          s + (Math.round(Number(f.amount)) || 0),
                                        0
                                      )
                                  )}`
                                : `Equal across ${
                                    Math.max(
                                      1,
                                      splitFriends
                                        .flatMap((f) => f.name.split(","))
                                        .map((n) => n.trim())
                                        .filter(Boolean).length
                                    ) + 1
                                  } people`}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => createSplitPayLink(order.order_id)}
                            className="w-full rounded bg-slate-900 py-1 text-[11px] font-semibold text-white hover:bg-slate-800"
                          >
                            Create Single Split Link
                          </button>
                        </div>
                      )}

                    {addFriendOrderId === order.order_id &&
                      splitLinksByOrder[order.order_id] && (
                        <div className="mt-2 space-y-1.5 rounded-lg border border-orange-200 bg-orange-50/60 p-2">
                          <div className="text-[10px] text-slate-600">
                            Add onto this same link (allocated from your ₹
                            {splitLinksByOrder[order.order_id].hostAmount} share).
                          </div>
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={addFriendName}
                              onChange={(e) => setAddFriendName(e.target.value)}
                              placeholder="Friend name (or comma-separated)"
                              className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                            />
                            <input
                              type="number"
                              min={1}
                              max={splitLinksByOrder[order.order_id].hostAmount}
                              value={addFriendAmount}
                              onChange={(e) =>
                                setAddFriendAmount(e.target.value)
                              }
                              placeholder="₹ auto"
                              className="w-16 rounded border border-slate-300 bg-white px-1.5 py-1 text-[11px]"
                            />
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              addFriendToExistingSplit(order.order_id)
                            }
                            className="w-full rounded bg-orange-600 py-1 text-[11px] font-semibold text-white hover:bg-orange-700"
                          >
                            Add to Existing Link
                          </button>
                        </div>
                      )}

                    {splitLinksByOrder[order.order_id] && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 rounded border border-emerald-200 bg-emerald-50 px-2 py-1">
                        <a
                          href={splitLinksByOrder[order.order_id].sharePath}
                          target="_blank"
                          rel="noreferrer"
                          className="truncate font-mono text-[10px] text-emerald-800 hover:underline"
                        >
                          {splitLinksByOrder[order.order_id].sharePath}
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            const full = `${window.location.origin}${splitLinksByOrder[order.order_id].sharePath}`;
                            navigator.clipboard.writeText(full);
                            setCopiedSplitId(order.order_id);
                            setTimeout(() => setCopiedSplitId(null), 2000);
                          }}
                          className="shrink-0 text-[10px] font-semibold text-emerald-700"
                        >
                          {copiedSplitId === order.order_id ? "Copied" : "Copy"}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

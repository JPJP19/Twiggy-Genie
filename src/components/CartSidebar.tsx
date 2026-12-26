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
  ExternalLink,
  Navigation,
} from "lucide-react";
import { getDishImageUrl } from "@/lib/food-images";
import { DeliveryChatPanel } from "./DeliveryChatPanel";
import { LiveOrderCard } from "./LiveOrderCard";
import { OrderRatingPanel, type OrderRatingData } from "./OrderRatingPanel";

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
  cross_contamination_verified?: boolean;
  allergy_warnings?: string[];
  requires_high_value_confirm: boolean;
}

export interface OrderSummary {
  order_id: string;
  status: string;
  restaurant_name: string;
  total_amount: number;
  eta_minutes: number;
  placed_at: string;
  rating?: OrderRatingData | null;
  items: { dish_id: string; name: string; quantity: number; unit_price: number }[];
}

export function CartSidebar({
  cart,
  orders,
  userPhone,
  phoneVerified,
  onOpenProfile,
  onCartUpdated,
  onOrderPlaced,
  onRefresh,
}: {
  cart: CartData;
  orders: OrderSummary[];
  userPhone?: string | null;
  phoneVerified?: boolean;
  onOpenProfile?: () => void;
  onCartUpdated: (next: CartData) => void;
  onOrderPlaced: () => void;
  onRefresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [previewConfId, setPreviewConfId] = useState<string | null>(null);
  const [highValueAck, setHighValueAck] = useState(false);
  const [pendingQtyAck, setPendingQtyAck] = useState<{
    dishId: string;
    quantity: number;
    message: string;
  } | null>(null);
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
  const [trackedHistoryId, setTrackedHistoryId] = useState<string | null>(null);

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

  async function updateQty(
    dishId: string,
    quantity: number,
    acknowledgeUnverifiedRisk = false
  ) {
    setBusy(true);
    setNotice(null);
    if (acknowledgeUnverifiedRisk) {
      setPendingQtyAck(null);
    }
    setPreviewConfId(null);
    setHighValueAck(false);
    try {
      let acknowledgementId: string | undefined;
      if (acknowledgeUnverifiedRisk) {
        const ackRes = await fetch("/api/allergen-ack", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dish_id: dishId,
            expected_warning: pendingQtyAck?.message,
          }),
        });
        const ackData = await ackRes.json().catch(() => ({}));
        if (!ackRes.ok) {
          setNotice(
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
          quantity,
          mode: "set",
          acknowledgement_id: acknowledgementId,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setPendingQtyAck(null);
        onCartUpdated(data);
      } else if (data.error === "UNVERIFIED_CROSS_CONTACT_ACK_REQUIRED") {
        setPendingQtyAck({
          dishId,
          quantity,
          message:
            data.warning_snapshot ||
            data.message ||
            "Cross-contamination and ingredient records are unverified. Acknowledge risk to increase quantity?",
        });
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
      const confirmRes = await fetch(
        `/api/orders/preview/${encodeURIComponent(previewConfId)}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expected_total: cart.total_amount }),
        }
      );
      if (!confirmRes.ok) {
        const d = await confirmRes.json().catch(() => ({}));
        setNotice(d.message || "Could not record quote confirmation.");
        return;
      }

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
    <aside className="flex h-full flex-col border-l border-[#EADFD0] bg-[#FFFDF9]">
      <div className="flex items-center justify-between border-b border-[#EADFD0] px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#FFF2EB] text-[#E85A1B]">
            <ShoppingBag className="h-4 w-4" />
          </span>
          <h2 className="font-display text-sm font-bold text-[#1C1917]">
            Live Cart
          </h2>
          {cart.item_count > 0 && (
            <span className="rounded-full bg-[#1B4D3E] px-2 py-0.5 text-[11px] font-bold text-white">
              {cart.item_count}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onRefresh}
            title="Refresh cart and orders"
            className="rounded-lg p-1.5 text-[#8A8178] hover:bg-[#FAF6F0] hover:text-[#1C1917] transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          {cart.items.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={clearAll}
              title="Clear cart"
              className="rounded-lg p-1.5 text-[#8A8178] hover:bg-rose-50 hover:text-rose-600 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {cart.items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#DFD2C0] bg-[#FAF6F0]/70 p-6 text-center">
            <ShoppingBag className="mx-auto h-7 w-7 text-[#C7B59E]" />
            <p className="mt-2 text-xs font-bold text-[#44403C]">
              Your cart is empty
            </p>
            <p className="mt-1 text-[11px] text-[#8A8178]">
              Pick dishes from Genie&apos;s cards or upload a food photo to get
              started.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {cart.restaurant && (
              <div className="rounded-xl border border-[#EADFD0] bg-[#FAF6F0] px-3 py-2.5">
                <div className="text-xs font-bold text-[#1C1917]">
                  {cart.restaurant.name}
                </div>
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#57534E]">
                  <span>{cart.restaurant.city}</span>
                  <span>•</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-[#1B4D3E]">
                    <Clock className="h-3 w-3" />
                    Est. ~{cart.eta_minutes} min
                  </span>
                </div>
              </div>
            )}

            <div className="divide-y divide-[#F0E7DA] rounded-2xl border border-[#EADFD0] bg-white overflow-hidden">
              {cart.items.map((item) => (
                <div
                  key={item.dish_id}
                  className="flex items-center justify-between gap-2.5 p-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <img
                      src={getDishImageUrl(item.name)}
                      alt={item.name}
                      className="h-11 w-11 shrink-0 rounded-xl object-cover border border-[#EADFD0] bg-[#F5EDE1]"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`inline-flex h-3 w-3 shrink-0 items-center justify-center rounded-[2px] border bg-white ${
                            item.veg_type === "veg"
                              ? "border-[#1B4D3E]"
                              : item.veg_type === "egg"
                                ? "border-amber-600"
                                : "border-rose-600"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              item.veg_type === "veg"
                                ? "bg-[#1B4D3E]"
                                : item.veg_type === "egg"
                                  ? "bg-amber-500"
                                  : "bg-rose-600"
                            }`}
                          />
                        </span>
                        <span className="truncate text-xs font-semibold text-[#1C1917]">
                          {item.name}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#57534E]">
                        ₹{item.unit_price} × {item.quantity} ={" "}
                        <strong className="text-[#1C1917]">
                          ₹{item.line_total}
                        </strong>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 rounded-xl border border-[#C8DDD4] bg-[#EAF3EF]/70 px-1 py-0.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => updateQty(item.dish_id, item.quantity - 1)}
                      className="rounded-lg p-1 text-[#1B4D3E] hover:bg-white transition-colors"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <span className="w-5 text-center text-xs font-bold text-[#1B4D3E]">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => updateQty(item.dish_id, item.quantity + 1)}
                      className="rounded-lg p-1 text-[#1B4D3E] hover:bg-white transition-colors"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {pendingQtyAck && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[11px] text-amber-950 space-y-2">
                <p className="font-medium leading-snug">{pendingQtyAck.message}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      updateQty(pendingQtyAck.dishId, pendingQtyAck.quantity, true)
                    }
                    className="rounded-lg bg-amber-800 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-900"
                  >
                    Acknowledge Risk &amp; Update
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingQtyAck(null)}
                    className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {cart.allergy_warnings && cart.allergy_warnings.length > 0 && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{cart.allergy_warnings[0]}</span>
              </div>
            )}

            {cart.over_budget && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Cart total (₹{cart.total_amount}) exceeds your ₹
                  {cart.user_budget} budget target.
                </span>
              </div>
            )}

            {/* Bill Receipt Card */}
            <div className="rounded-2xl border border-[#EADFD0] bg-[#FAF6F0] p-3.5 space-y-2.5">
              <div className="space-y-1 text-[11.5px] text-[#57534E]">
                <div className="flex justify-between">
                  <span>Item subtotal</span>
                  <span className="font-medium text-[#1C1917]">
                    ₹{cart.subtotal_amount}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Delivery fee</span>
                  <span className="font-medium text-[#1B4D3E]">
                    {cart.delivery_fee === 0 ? "Free" : `₹${cart.delivery_fee}`}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Platform fee + GST (5%)</span>
                  <span className="font-medium text-[#1C1917]">
                    ₹{cart.platform_fee + cart.gst_amount}
                  </span>
                </div>
                {cart.discount_amount > 0 && (
                  <div className="flex justify-between font-semibold text-[#1B4D3E]">
                    <span>Twiggy saver discount</span>
                    <span>-₹{cart.discount_amount}</span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between border-t border-dashed border-[#DFD2C0] pt-2.5 text-sm font-extrabold text-[#1C1917]">
                <span>Total Payable</span>
                <span>₹{cart.total_amount}</span>
              </div>

              {!previewConfId ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePreview}
                  className="w-full rounded-xl bg-[#1B4D3E] py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#153D31] disabled:opacity-50 transition-colors"
                >
                  Preview Order
                </button>
              ) : (
                <div className="space-y-2.5 border-t border-[#EADFD0] pt-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#1B4D3E]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Order preview ready — confirm to place</span>
                  </div>

                  {cart.requires_high_value_confirm && (
                    <label className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-950 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={highValueAck}
                        onChange={(e) => setHighValueAck(e.target.checked)}
                        className="mt-0.5 accent-[#E85A1B]"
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
                    className="w-full rounded-xl bg-gradient-to-r from-[#E85A1B] to-[#D1490F] py-2.5 text-xs font-bold text-white shadow-xs hover:brightness-105 disabled:opacity-50 transition-all"
                  >
                    Confirm &amp; Place Order • ₹{cart.total_amount}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {notice && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs font-medium text-rose-700">
            {notice}
          </div>
        )}

        {/* Group Order Panel */}
        <div className="rounded-2xl border border-[#C8DDD4] bg-[#EAF3EF]/55 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#1B4D3E]">
              <Users className="h-3.5 w-3.5" />
              <span>Group Order</span>
            </div>
            {!groupSharePath && (
              <button
                type="button"
                disabled={busy}
                onClick={startGroupOrder}
                className="rounded-xl border border-[#C8DDD4] bg-white px-3 py-1 text-[11px] font-bold text-[#1B4D3E] hover:bg-[#1B4D3E] hover:text-white transition-colors"
              >
                Create Invite
              </button>
            )}
          </div>
          {groupSharePath ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 rounded-xl border border-[#C8DDD4] bg-white px-3 py-2">
                <a
                  href={groupSharePath}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-[#C9460E] hover:underline"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open Group Bag
                </a>
                <button
                  type="button"
                  onClick={() => {
                    const full = `${window.location.origin}${groupSharePath}`;
                    navigator.clipboard.writeText(full);
                    setCopiedGroup(true);
                    setTimeout(() => setCopiedGroup(false), 2000);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#FAF6F0] px-2.5 py-1 text-[11px] font-semibold text-[#1C1917] border border-[#EADFD0]"
                >
                  {copiedGroup ? (
                    <>
                      <Check className="h-3 w-3 text-[#1B4D3E]" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy Invite
                    </>
                  )}
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={pullGroupOrder}
                className="w-full rounded-xl bg-[#1B4D3E] py-2 text-[11px] font-bold text-white hover:bg-[#153D31] transition-colors"
              >
                Pull Friends&apos; Items Into Cart
              </button>
            </div>
          ) : (
            <p className="text-[11px] text-[#44403C]">
              Invite friends to add safe dishes to one shared bag.
            </p>
          )}
        </div>

        {/* Active Orders */}
        {activeOrders.length > 0 && (
          <div className="border-t border-[#EADFD0] pt-4 space-y-2.5">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#C9460E]">
              Live Order Tracking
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
                <DeliveryChatPanel
                  orderId={order.order_id}
                  status={order.status}
                  userPhone={userPhone}
                  phoneVerified={phoneVerified}
                  onOpenProfile={onOpenProfile}
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleCancelOrder(order.order_id)}
                  className="text-[11px] font-semibold text-rose-600 hover:underline pl-1"
                >
                  Cancel {order.order_id}
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Order History */}
        <div className="border-t border-[#EADFD0] pt-4">
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#8A8178]">
            Order History
          </h3>
          {orders.length === 0 ? (
            <p className="mt-2 text-xs text-[#8A8178]">
              No past orders placed yet.
            </p>
          ) : (
            <div className="mt-2.5 space-y-2.5">
              {orders.map((order) => {
                const canCancel =
                  order.status !== "DELIVERED" && order.status !== "CANCELLED";
                const existingSplit = splitLinksByOrder[order.order_id];
                const showTrack = trackedHistoryId === order.order_id;

                return (
                  <div
                    key={order.order_id}
                    className="rounded-2xl border border-[#EADFD0] bg-white p-3 space-y-2 shadow-2xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-bold text-[#1C1917]">
                        {order.order_id}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold border ${
                          order.status === "CANCELLED"
                            ? "bg-rose-50 text-rose-700 border-rose-200"
                            : order.status === "DELIVERED"
                              ? "bg-[#EAF3EF] text-[#1B4D3E] border-[#C8DDD4]"
                              : "bg-[#FFF2EB] text-[#C9460E] border-[#F3C8B2]"
                        }`}
                      >
                        {order.status.replace(/_/g, " ")}
                      </span>
                    </div>
                    <div className="text-xs font-bold text-[#1C1917]">
                      {order.restaurant_name} • ₹{order.total_amount}
                    </div>
                    {order.items.length > 0 && (
                      <div className="text-[11px] text-[#57534E]">
                        {order.items
                          .map((i) => `${i.quantity}× ${i.name}`)
                          .join(", ")}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReorder(order.order_id)}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-[#C9460E] hover:underline"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reorder
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setTrackedHistoryId(showTrack ? null : order.order_id)
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1B4D3E] hover:underline"
                      >
                        <Navigation className="h-3 w-3" />
                        {showTrack ? "Hide Tracker" : "Track"}
                      </button>
                      {order.status !== "CANCELLED" &&
                        (existingSplit ? (
                          <>
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1B4D3E]">
                              <CheckCircle2 className="h-3 w-3" />
                              {`Split (${existingSplit.paidFriends}/${existingSplit.totalFriends} paid)`}
                            </span>
                            {existingSplit.hostAmount > 0 &&
                              existingSplit.totalFriends < 15 && (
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
                                  className="inline-flex items-center gap-0.5 text-[11px] font-bold text-[#C9460E] hover:underline"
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
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#44403C] hover:text-[#C9460E]"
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
                          className="text-[11px] font-semibold text-rose-600 hover:underline"
                        >
                          Cancel
                        </button>
                      )}
                    </div>

                    {showTrack && (
                      <>
                        <LiveOrderCard
                          orderId={order.order_id}
                          initialStatus={order.status}
                          restaurantName={order.restaurant_name}
                          totalAmount={order.total_amount}
                          etaMinutes={order.eta_minutes}
                          onStatusChange={onRefresh}
                        />
                        {order.status !== "CANCELLED" && (
                          <DeliveryChatPanel
                            orderId={order.order_id}
                            status={order.status}
                            userPhone={userPhone}
                            phoneVerified={phoneVerified}
                            onOpenProfile={onOpenProfile}
                          />
                        )}
                      </>
                    )}

                    {order.status === "DELIVERED" && (
                      <OrderRatingPanel
                        orderId={order.order_id}
                        initialRating={order.rating}
                        onRated={() => onRefresh()}
                      />
                    )}

                    {splitOrderId === order.order_id && !existingSplit && (
                      <div className="mt-2 space-y-2 rounded-xl border border-[#EADFD0] bg-[#FAF6F0] p-2.5">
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
                                className="min-w-0 flex-1 rounded-lg border border-[#DFD2C0] bg-white px-2.5 py-1 text-[11px] focus:border-[#E85A1B] focus:outline-none"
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
                                className="w-16 rounded-lg border border-[#DFD2C0] bg-white px-2 py-1 text-[11px] focus:border-[#E85A1B] focus:outline-none"
                              />
                              {splitFriends.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSplitFriends(
                                      splitFriends.filter((_, i) => i !== idx)
                                    )
                                  }
                                  className="px-1 text-xs text-[#8A8178] hover:text-rose-600"
                                  title="Remove friend"
                                >
                                  ×
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-[#57534E]">
                          <button
                            type="button"
                            disabled={splitFriends.length >= 15}
                            onClick={() =>
                              setSplitFriends([
                                ...splitFriends,
                                { name: "", amount: "" },
                              ])
                            }
                            className="inline-flex items-center gap-0.5 font-bold text-[#C9460E] hover:underline disabled:opacity-40"
                          >
                            <Plus className="h-3 w-3" />
                            Add friend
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
                          className="w-full rounded-xl bg-[#1B4D3E] py-1.5 text-[11px] font-bold text-white hover:bg-[#153D31] transition-colors"
                        >
                          Create Single Split Link
                        </button>
                        <p className="text-[10px] text-[#8A8178] text-center">
                          Simulated payment link — no real money charged
                        </p>
                      </div>
                    )}

                    {addFriendOrderId === order.order_id && existingSplit && (
                      <div className="mt-2 space-y-1.5 rounded-xl border border-[#F3C8B2] bg-[#FFF2EB]/60 p-2.5">
                        <div className="text-[10px] text-[#57534E]">
                          Add onto the existing link (from your ₹
                          {existingSplit.hostAmount} share).
                        </div>
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={addFriendName}
                            onChange={(e) => setAddFriendName(e.target.value)}
                            placeholder="Friend name (or comma-separated)"
                            className="min-w-0 flex-1 rounded-lg border border-[#DFD2C0] bg-white px-2.5 py-1 text-[11px]"
                          />
                          <input
                            type="number"
                            min={1}
                            max={existingSplit.hostAmount}
                            value={addFriendAmount}
                            onChange={(e) => setAddFriendAmount(e.target.value)}
                            placeholder="₹ auto"
                            className="w-16 rounded-lg border border-[#DFD2C0] bg-white px-2 py-1 text-[11px]"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            addFriendToExistingSplit(order.order_id)
                          }
                          className="w-full rounded-xl bg-[#E85A1B] py-1.5 text-[11px] font-bold text-white hover:bg-[#C9460E]"
                        >
                          Add to Existing Link
                        </button>
                      </div>
                    )}

                    {existingSplit && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 rounded-xl border border-[#C8DDD4] bg-[#EAF3EF] px-2.5 py-1.5">
                        <a
                          href={existingSplit.sharePath}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-[#1B4D3E] hover:underline"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Open Split Pay Page
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            const full = `${window.location.origin}${existingSplit.sharePath}`;
                            navigator.clipboard.writeText(full);
                            setCopiedSplitId(order.order_id);
                            setTimeout(() => setCopiedSplitId(null), 2000);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-0.5 text-[10.5px] font-bold text-[#1B4D3E] border border-[#C8DDD4]"
                        >
                          {copiedSplitId === order.order_id ? (
                            <>
                              <Check className="h-3 w-3" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              Copy Link
                            </>
                          )}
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

"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { CheckCircle2, CreditCard, UtensilsCrossed, ArrowLeft } from "lucide-react";

interface SplitLinkPayload {
  id: string;
  creator_name: string;
  order_id: string;
  restaurant_name: string;
  items_summary: { name: string; quantity: number; unit_price: number }[];
  total_amount: number;
  shares: {
    id: string;
    name: string;
    amount: number;
    paid: boolean;
    paidAt: string | null;
  }[];
  expires_at: string;
}

export default function SplitPaymentPage() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const splitId = params.id;
  const token = searchParams.get("token") || "";

  const [data, setData] = useState<SplitLinkPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [payingId, setPayingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(
      `/api/split-links/${encodeURIComponent(splitId)}?token=${encodeURIComponent(token)}`
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setError(body.error || "Payment link is invalid or expired.");
      return;
    }
    setData(await res.json());
  }, [splitId, token]);

  useEffect(() => {
    load();
  }, [load]);

  async function handlePayShare(shareId: string) {
    setPayingId(shareId);
    setError(null);
    try {
      const res = await fetch(`/api/split-links/${encodeURIComponent(splitId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, share_id: shareId }),
      });
      const body = await res.json();
      if (!res.ok) {
        setError(body.error || "Payment failed.");
        return;
      }
      setData((prev) => (prev ? { ...prev, shares: body.shares } : prev));
    } finally {
      setPayingId(null);
    }
  }

  if (error && !data) {
    return (
      <div className="mx-auto max-w-md p-8 text-center">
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
        Loading payment summary...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4">
      <div className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-orange-600 text-white">
            <UtensilsCrossed className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-sm font-bold text-slate-900">
              Pay Share for {data.creator_name}&apos;s Order
            </h1>
            <p className="text-[11px] text-slate-500">
              {data.restaurant_name} • Order {data.order_id}
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Order Items
          </div>
          {data.items_summary.map((item, idx) => (
            <div
              key={`${item.name}-${idx}`}
              className="flex items-center justify-between text-slate-700"
            >
              <span>
                {item.quantity} × {item.name}
              </span>
              <span>₹{item.unit_price * item.quantity}</span>
            </div>
          ))}
          <div className="flex items-center justify-between border-t border-slate-200 pt-1.5 font-bold text-slate-900">
            <span>Total Paid by {data.creator_name}</span>
            <span>₹{data.total_amount}</span>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        <div className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Select Your Name to Pay
          </div>
          {data.shares.map((share) => (
            <div
              key={share.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 p-3"
            >
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  {share.name}
                </div>
                <div className="text-xs font-bold text-slate-700">
                  ₹{share.amount}
                </div>
              </div>

              {share.paid ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 border border-emerald-200">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Paid
                </span>
              ) : (
                <button
                  type="button"
                  disabled={payingId === share.id}
                  onClick={() => handlePayShare(share.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  {payingId === share.id ? "Paying..." : `Pay ₹${share.amount}`}
                </button>
              )}
            </div>
          ))}
        </div>

        <p className="text-center text-[11px] text-slate-400">
          Simulated split-payment demo — no real money is charged.
        </p>
      </div>
    </div>
  );
}

"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { CheckCircle2, CreditCard, ArrowLeft } from "lucide-react";
import { TwiggyLogo } from "@/components/TwiggyLogo";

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

function SplitPaymentInner() {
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

  async function handlePayShare(shareId: string, expectedAmount: number) {
    setPayingId(shareId);
    setError(null);
    try {
      const res = await fetch(`/api/split-links/${encodeURIComponent(splitId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          share_id: shareId,
          expected_amount: expectedAmount,
        }),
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
      <div className="min-h-screen bg-[#FAF6F0] p-12 text-center text-sm text-[#57534E]">
        Loading payment summary...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FAF6F0] p-4 sm:p-8 flex items-center justify-center">
      <div className="w-full max-w-md rounded-3xl border border-[#EADFD0] bg-[#FFFDF9] p-6 shadow-md space-y-5">
        <div className="flex items-center gap-3 border-b border-[#EADFD0] pb-4">
          <TwiggyLogo size="md" />
          <div>
            <h1 className="font-display text-base font-bold text-[#1C1917]">
              Pay Share for {data.creator_name}&apos;s Order
            </h1>
            <p className="text-[11px] text-[#57534E]">
              {data.restaurant_name} • Order {data.order_id}
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-[#EADFD0] bg-[#FAF6F0] p-3.5 space-y-2 text-xs">
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#8A8178]">
            Order Summary
          </div>
          {data.items_summary.map((item, idx) => (
            <div
              key={`${item.name}-${idx}`}
              className="flex items-center justify-between text-[#44403C]"
            >
              <span>
                {item.quantity} × {item.name}
              </span>
              <span className="font-semibold text-[#1C1917]">
                ₹{item.unit_price * item.quantity}
              </span>
            </div>
          ))}
          <div className="flex items-center justify-between border-t border-dashed border-[#DFD2C0] pt-2 font-extrabold text-[#1C1917]">
            <span>Total Paid by {data.creator_name}</span>
            <span>₹{data.total_amount}</span>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
            {error}
          </div>
        )}

        <div className="space-y-2.5">
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#8A8178]">
            Select Your Name to Settle
          </div>
          {data.shares.map((share) => (
            <div
              key={share.id}
              className="flex items-center justify-between gap-2 rounded-2xl border border-[#EADFD0] bg-white p-3.5"
            >
              <div>
                <div className="text-xs font-bold text-[#1C1917]">
                  {share.name}
                </div>
                <div className="text-sm font-extrabold text-[#1B4D3E]">
                  ₹{share.amount}
                </div>
              </div>

              {share.paid ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-[#C8DDD4] bg-[#EAF3EF] px-3 py-1 text-xs font-bold text-[#1B4D3E]">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Paid
                </span>
              ) : (
                <button
                  type="button"
                  disabled={payingId === share.id}
                  onClick={() => handlePayShare(share.id, share.amount)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#E85A1B] to-[#D1490F] px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:brightness-105 disabled:opacity-50 transition-all"
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  {payingId === share.id ? "Processing..." : `Pay ₹${share.amount}`}
                </button>
              )}
            </div>
          ))}
        </div>

        <p className="text-center text-[11px] text-[#8A8178]">
          Simulated split-payment demo — no real money is charged.
        </p>
      </div>
    </div>
  );
}

export default function SplitPaymentPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#FAF6F0] p-12 text-center text-sm text-[#57534E]">
          Loading payment summary...
        </div>
      }
    >
      <SplitPaymentInner />
    </Suspense>
  );
}

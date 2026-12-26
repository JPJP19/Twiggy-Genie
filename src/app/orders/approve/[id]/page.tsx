"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  MapPin,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { TwiggyLogo } from "@/components/TwiggyLogo";

interface QuoteDetails {
  confirmation_id: string;
  restaurant_name: string;
  items: { dish_id: string; name: string; unit_price: number; quantity: number; line_total: number }[];
  delivery_address: string;
  subtotal_amount: number;
  delivery_fee: number;
  platform_fee: number;
  gst_amount: number;
  discount_amount: number;
  total_amount: number;
  eta_minutes: number;
  cross_contamination_verified?: boolean;
  allergy_warnings?: string[];
  requires_high_value_confirm: boolean;
  user_confirmed_at: string | null;
  high_value_approved_at: string | null;
  used: boolean;
  expires_at: string;
}

export default function ApproveOrderQuotePage() {
  const params = useParams<{ id: string }>();
  const quoteId = params.id;

  const [quote, setQuote] = useState<QuoteDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(
      `/api/orders/preview/${encodeURIComponent(quoteId)}`,
      { cache: "no-store" }
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(
        res.status === 401
          ? "Please sign in to your Twiggy Genie account in this browser to approve this order quote."
          : body.message || body.error || "Could not load quote."
      );
      return;
    }
    setQuote(body);
    setError(null);
  }, [quoteId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleConfirmQuote() {
    if (!quote) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/orders/preview/${encodeURIComponent(quote.confirmation_id)}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expected_total: quote.total_amount }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message || data.error || "Failed to confirm quote.");
        return;
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveHighValue() {
    if (!quote) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/orders/preview/${encodeURIComponent(quote.confirmation_id)}/approve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expected_total: quote.total_amount }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message || data.error || "Failed to approve high-value total.");
        return;
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  const readyForAgentPlace =
    Boolean(quote?.user_confirmed_at) &&
    (!quote?.requires_high_value_confirm || Boolean(quote?.high_value_approved_at));

  return (
    <div className="min-h-screen bg-[#FAF6F0] p-4 sm:p-8 flex items-center justify-center">
      <div className="w-full max-w-lg rounded-3xl border border-[#EADFD0] bg-[#FFFDF9] p-6 shadow-md space-y-5">
        <div className="flex items-center justify-between border-b border-[#EADFD0] pb-4">
          <div className="flex items-center gap-3">
            <TwiggyLogo size="md" />
            <div>
              <h1 className="font-display text-base font-bold text-[#1C1917]">
                Out-of-Band Order Consent
              </h1>
              <p className="text-[11px] text-[#57534E]">
                Required human approval before an external AI assistant can place your order
              </p>
            </div>
          </div>
          <Link
            href="/"
            className="inline-flex items-center gap-1 rounded-xl border border-[#EADFD0] bg-white px-3 py-1.5 text-xs font-semibold text-[#1C1917]"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-[#E85A1B]" />
            App
          </Link>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
            {error}
          </div>
        )}

        {quote && (
          <>
            <div className="rounded-2xl border border-[#EADFD0] bg-[#FAF6F0] p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#1C1917]">{quote.restaurant_name}</span>
                <span className="font-mono text-[11px] text-[#8A8178]">
                  {quote.confirmation_id}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-[#57534E]">
                <MapPin className="h-3.5 w-3.5 text-[#E85A1B]" />
                <span>{quote.delivery_address}</span>
              </div>
              <div className="border-t border-[#EADFD0] pt-2 space-y-1">
                {quote.items.map((item) => (
                  <div key={item.dish_id} className="flex justify-between">
                    <span>
                      {item.quantity} × {item.name}
                    </span>
                    <span className="font-semibold">₹{item.line_total}</span>
                  </div>
                ))}
              </div>
              <div className="border-t border-dashed border-[#DFD2C0] pt-2 space-y-1 text-[11px] text-[#57534E]">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span>₹{quote.subtotal_amount}</span>
                </div>
                <div className="flex justify-between">
                  <span>Delivery + Platform + GST</span>
                  <span>
                    ₹{quote.delivery_fee + quote.platform_fee + quote.gst_amount}
                  </span>
                </div>
                {quote.discount_amount > 0 && (
                  <div className="flex justify-between text-[#1B4D3E]">
                    <span>Discount</span>
                    <span>-₹{quote.discount_amount}</span>
                  </div>
                )}
                <div className="flex justify-between pt-1 text-sm font-extrabold text-[#1C1917]">
                  <span>Total Payable</span>
                  <span>₹{quote.total_amount}</span>
                </div>
              </div>
            </div>

            {quote.allergy_warnings && quote.allergy_warnings.length > 0 && (
              <div className="space-y-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900">
                <div className="flex items-center gap-1.5 font-bold">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-rose-700" />
                  <span>Unverified Allergen Cross-Contact Warning</span>
                </div>
                {quote.allergy_warnings.map((w, idx) => (
                  <p key={idx} className="leading-snug text-[11px]">
                    {w}
                  </p>
                ))}
              </div>
            )}

            {quote.requires_high_value_confirm && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  This order exceeds ₹2,000 and requires both quote confirmation and separate high-value approval of ₹{quote.total_amount}.
                </span>
              </div>
            )}

            <div className="space-y-2.5">
              {!quote.user_confirmed_at ? (
                <button
                  type="button"
                  disabled={busy || quote.used}
                  onClick={handleConfirmQuote}
                  className="w-full rounded-xl bg-gradient-to-r from-[#E85A1B] to-[#D1490F] py-2.5 text-xs font-bold text-white shadow-xs hover:brightness-105 disabled:opacity-50"
                >
                  {busy ? "Confirming..." : `Step 1: Confirm Quote (₹${quote.total_amount})`}
                </button>
              ) : (
                <div className="flex items-center gap-2 rounded-xl border border-[#C8DDD4] bg-[#EAF3EF] px-3 py-2 text-xs font-semibold text-[#1B4D3E]">
                  <CheckCircle2 className="h-4 w-4" />
                  Quote confirmed ({new Date(quote.user_confirmed_at).toLocaleTimeString()})
                </div>
              )}

              {quote.requires_high_value_confirm && quote.user_confirmed_at && !quote.high_value_approved_at && (
                <button
                  type="button"
                  disabled={busy || quote.used}
                  onClick={handleApproveHighValue}
                  className="w-full rounded-xl bg-[#1B4D3E] py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#153D31] disabled:opacity-50"
                >
                  {busy
                    ? "Approving..."
                    : `Step 2: Approve High-Value Order (₹${quote.total_amount})`}
                </button>
              )}

              {quote.high_value_approved_at && (
                <div className="flex items-center gap-2 rounded-xl border border-[#C8DDD4] bg-[#EAF3EF] px-3 py-2 text-xs font-semibold text-[#1B4D3E]">
                  <ShieldCheck className="h-4 w-4" />
                  High-value total ₹{quote.total_amount} approved
                </div>
              )}

              {readyForAgentPlace && (
                <p className="text-center text-xs font-semibold text-[#1B4D3E]">
                  Consent recorded on server. Your assistant can now finalize the order.
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

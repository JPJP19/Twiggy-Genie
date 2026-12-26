"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, ShieldAlert } from "lucide-react";
import { TwiggyLogo } from "@/components/TwiggyLogo";

interface AllergenPreview {
  dish_id: string;
  dish_name: string;
  restaurant_name: string;
  declared_allergens: string[];
  requires_acknowledgement: boolean;
  warning_snapshot: string | null;
}

interface AckReceipt {
  acknowledgement_id: string;
  expires_at: string;
}

export default function AllergenAckPage() {
  const params = useParams<{ dishId: string }>();
  const dishId = params.dishId;

  const [preview, setPreview] = useState<AllergenPreview | null>(null);
  const [receipt, setReceipt] = useState<AckReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(
      `/api/allergen-ack?dish_id=${encodeURIComponent(dishId)}`,
      { cache: "no-store" }
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(
        res.status === 401
          ? "Please sign in to your Twiggy Genie account in this browser to review and acknowledge allergen risk."
          : body.message || body.error || "Could not load allergen warning."
      );
      return;
    }
    setPreview(body);
    setError(null);
  }, [dishId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleAcknowledge() {
    if (!preview || !preview.warning_snapshot) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/allergen-ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dish_id: preview.dish_id,
          expected_warning: preview.warning_snapshot,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.message || data.error || "Could not record acknowledgement.");
        return;
      }
      setReceipt({
        acknowledgement_id: data.acknowledgement_id,
        expires_at: data.expires_at,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#FAF6F0] p-4 sm:p-8 flex items-center justify-center">
      <div className="w-full max-w-lg rounded-3xl border border-[#EADFD0] bg-[#FFFDF9] p-6 shadow-md space-y-5">
        <div className="flex items-center justify-between border-b border-[#EADFD0] pb-4">
          <div className="flex items-center gap-3">
            <TwiggyLogo size="md" />
            <div>
              <h1 className="font-display text-base font-bold text-[#1C1917]">
                Unverified Allergen Risk Consent
              </h1>
              <p className="text-[11px] text-[#57534E]">
                Out-of-band human acknowledgement required before adding to cart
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

        {preview && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[#EADFD0] bg-[#FAF6F0] p-4 text-xs space-y-1.5">
              <div className="font-bold text-sm text-[#1C1917]">
                {preview.dish_name}
              </div>
              <div className="text-[#57534E]">
                {preview.restaurant_name} • Dish {preview.dish_id}
              </div>
              <div className="text-[11px] text-[#44403C]">
                Your declared allergens:{" "}
                <strong>
                  {preview.declared_allergens.join(", ") || "None"}
                </strong>
              </div>
            </div>

            {preview.warning_snapshot ? (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-3 text-xs text-amber-950">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>{preview.warning_snapshot}</span>
              </div>
            ) : (
              <div className="rounded-xl border border-[#C8DDD4] bg-[#EAF3EF] px-3.5 py-3 text-xs text-[#1B4D3E]">
                No unverified allergen acknowledgement is required for this dish on your current profile.
              </div>
            )}

            {receipt ? (
              <div className="flex items-start gap-2 rounded-xl border border-[#C8DDD4] bg-[#EAF3EF] px-3.5 py-3 text-xs font-semibold text-[#1B4D3E]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div>
                    Allergen acknowledgement recorded ({receipt.acknowledgement_id}).
                  </div>
                  <div className="mt-0.5 text-[11px] font-normal">
                    Valid until {new Date(receipt.expires_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. You may now add this dish in Twiggy or tell your assistant to retry `add_to_cart`.
                  </div>
                </div>
              </div>
            ) : (
              preview.requires_acknowledgement && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleAcknowledge}
                  className="w-full rounded-xl bg-amber-800 py-2.5 text-xs font-bold text-white hover:bg-amber-900 disabled:opacity-50"
                >
                  I Acknowledge Unverified Cross-Contact Risk
                </button>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}

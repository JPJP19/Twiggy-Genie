"use client";

import { useState } from "react";
import { Star } from "lucide-react";

export interface OrderRatingData {
  food_rating: number;
  delivery_rating: number;
  review_text: string;
  created_at: string;
}

function StarRow({
  label,
  value,
  onChange,
  readOnly,
}: {
  label: string;
  value: number;
  onChange?: (val: number) => void;
  readOnly?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[11px] font-medium text-[#44403C]">{label}</span>
      <div className="flex items-center gap-0.5">
        {[1, 2, 3, 4, 5].map((star) => {
          const filled = star <= value;
          return readOnly ? (
            <Star
              key={star}
              className={`h-3.5 w-3.5 ${
                filled ? "fill-amber-400 text-amber-500" : "text-[#D6CCBE]"
              }`}
            />
          ) : (
            <button
              key={star}
              type="button"
              onClick={() => onChange?.(star)}
              aria-label={`Rate ${label} ${star} out of 5`}
              className="p-0.5 transition-transform hover:scale-110"
            >
              <Star
                className={`h-4 w-4 ${
                  filled ? "fill-amber-400 text-amber-500" : "text-[#D6CCBE]"
                }`}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function OrderRatingPanel({
  orderId,
  initialRating,
  onRated,
}: {
  orderId: string;
  initialRating?: OrderRatingData | null;
  onRated?: (rating: OrderRatingData) => void;
}) {
  const [savedRating, setSavedRating] = useState<OrderRatingData | null>(
    initialRating ?? null
  );
  const [expanded, setExpanded] = useState(false);
  const [foodRating, setFoodRating] = useState(5);
  const [deliveryRating, setDeliveryRating] = useState(5);
  const [reviewText, setReviewText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rating = initialRating ?? savedRating;

  if (rating) {
    return (
      <div className="mt-2 rounded-xl border border-[#C8DDD4] bg-[#F4F9F6] px-2.5 py-2 space-y-1">
        <StarRow label="Food quality" value={rating.food_rating} readOnly />
        <StarRow label="Delivery partner" value={rating.delivery_rating} readOnly />
        {rating.review_text && (
          <p className="text-[11px] italic text-[#355E51] pt-0.5">
            &ldquo;{rating.review_text}&rdquo;
          </p>
        )}
      </div>
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(orderId)}/rating`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            food_rating: foodRating,
            delivery_rating: deliveryRating,
            review_text: reviewText.trim(),
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not submit rating.");
        return;
      }
      setSavedRating(data.rating);
      setExpanded(false);
      onRated?.(data.rating);
    } catch {
      setError("Network error while saving rating.");
    } finally {
      setSubmitting(false);
    }
  }

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="mt-2 inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 transition-colors"
      >
        <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
        Rate Food &amp; Delivery
      </button>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-2 rounded-xl border border-[#DFD2C0] bg-[#FAF6F0] p-2.5 space-y-2"
    >
      <StarRow
        label="Food quality"
        value={foodRating}
        onChange={setFoodRating}
      />
      <StarRow
        label="Delivery partner"
        value={deliveryRating}
        onChange={setDeliveryRating}
      />
      <textarea
        rows={2}
        maxLength={300}
        value={reviewText}
        onChange={(e) => setReviewText(e.target.value)}
        placeholder="Optional feedback on taste, packaging, or delivery..."
        className="w-full rounded-lg border border-[#DFD2C0] bg-white px-2.5 py-1.5 text-xs text-[#1C1917] placeholder:text-[#8A8178] focus:border-[#E85A1B] focus:outline-none"
      />
      {error && <p className="text-[11px] font-medium text-rose-700">{error}</p>}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="rounded-lg border border-[#DFD2C0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#57534E]"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={submitting}
          className="rounded-lg bg-[#E85A1B] px-3 py-1 text-[11px] font-bold text-white hover:brightness-105 disabled:opacity-50"
        >
          {submitting ? "Saving..." : "Submit Rating"}
        </button>
      </div>
    </form>
  );
}

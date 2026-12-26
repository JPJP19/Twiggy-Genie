"use client";

import { useEffect, useState } from "react";
import { Check, Clock, Package, XCircle } from "lucide-react";

interface OrderSnapshot {
  order_id: string;
  status: string;
  restaurant_name: string;
  total_amount: number;
  eta_minutes: number;
  delivery_address: string;
  timeline?: { status: string; completed: boolean }[];
}

const STAGES = [
  { key: "PLACED", label: "Placed" },
  { key: "ACCEPTED", label: "Accepted" },
  { key: "PREPARING", label: "Preparing" },
  { key: "OUT_FOR_DELIVERY", label: "On the way" },
  { key: "DELIVERED", label: "Delivered" },
];

export function LiveOrderCard({
  orderId,
  initialStatus,
  restaurantName,
  totalAmount,
  etaMinutes,
  onStatusChange,
}: {
  orderId: string;
  initialStatus: string;
  restaurantName: string;
  totalAmount: number;
  etaMinutes: number;
  onStatusChange?: () => void;
}) {
  const [snapshot, setSnapshot] = useState<OrderSnapshot>({
    order_id: orderId,
    status: initialStatus,
    restaurant_name: restaurantName,
    total_amount: totalAmount,
    eta_minutes: etaMinutes,
    delivery_address: "",
  });

  useEffect(() => {
    if (
      snapshot.status === "DELIVERED" ||
      snapshot.status === "CANCELLED"
    ) {
      return;
    }

    const es = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/stream`);
    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as OrderSnapshot;
        setSnapshot(data);
        onStatusChange?.();
        if (data.status === "DELIVERED" || data.status === "CANCELLED") {
          es.close();
        }
      } catch {
        // ignore malformed chunk
      }
    };
    es.onerror = () => {
      es.close();
    };
    return () => {
      es.close();
    };
  }, [orderId, snapshot.status, onStatusChange]);

  const currentIdx = STAGES.findIndex((s) => s.key === snapshot.status);
  const isCancelled = snapshot.status === "CANCELLED";
  const isDelivered = snapshot.status === "DELIVERED";

  return (
    <div className="animate-card-in mt-3 rounded-2xl border border-[#EADFD0] bg-[#FFFDF9] p-4 text-xs shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-[#1C1917]">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#FFF2EB] text-[#E85A1B]">
            <Package className="h-4 w-4" />
          </span>
          <div>
            <div className="text-xs font-bold text-[#1C1917]">
              {snapshot.restaurant_name}
            </div>
            <div className="font-mono text-[10px] text-[#8A8178]">
              {snapshot.order_id}
            </div>
          </div>
        </div>
        <span
          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
            isCancelled
              ? "bg-rose-50 text-rose-700 border-rose-200"
              : isDelivered
                ? "bg-[#EAF3EF] text-[#1B4D3E] border-[#C8DDD4]"
                : "bg-[#FFF2EB] text-[#C9460E] border-[#F8D0BD]"
          }`}
        >
          {snapshot.status.replace(/_/g, " ")}
        </span>
      </div>

      {isCancelled ? (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50/80 px-3 py-2 text-rose-700">
          <XCircle className="h-4 w-4 shrink-0" />
          <span className="font-medium">This order was cancelled.</span>
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-5 gap-1.5">
          {STAGES.map((stage, idx) => {
            const done = idx <= currentIdx;
            const active = idx === currentIdx && !isDelivered;
            return (
              <div key={stage.key} className="flex flex-col items-center gap-1.5">
                <div
                  className={`flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold transition-colors ${
                    done
                      ? "bg-[#1B4D3E] text-white shadow-2xs"
                      : "bg-[#F5EDE1] text-[#8A8178]"
                  } ${active ? "ring-4 ring-[#C8DDD4]/70" : ""}`}
                >
                  {done ? <Check className="h-3.5 w-3.5" /> : idx + 1}
                </div>
                <span
                  className={`text-center text-[10px] leading-tight ${
                    done
                      ? "font-semibold text-[#1C1917]"
                      : "text-[#8A8178]"
                  }`}
                >
                  {stage.label}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#EADFD0] pt-2.5 text-[11px] text-[#57534E]">
        <span className="font-semibold text-[#1C1917]">
          Paid ₹{snapshot.total_amount}
        </span>
        <span className="rounded-full bg-[#FAF6F0] px-2 py-0.5 text-[10px] text-[#78716C] border border-[#EADFD0]">
          Simulated kitchen &amp; courier lifecycle
        </span>
        <span className="inline-flex items-center gap-1 font-medium text-[#1B4D3E]">
          <Clock className="h-3 w-3" />
          {isDelivered
            ? "Delivered"
            : `Est. ~${snapshot.eta_minutes} min`}
        </span>
      </div>
    </div>
  );
}

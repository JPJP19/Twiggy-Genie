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

  return (
    <div className="mt-2 rounded-xl border border-orange-200 bg-orange-50/70 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
          <Package className="h-4 w-4 text-orange-600" />
          <span>{snapshot.order_id}</span>
          <span className="text-slate-500 font-normal">
            • {snapshot.restaurant_name}
          </span>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
            isCancelled
              ? "bg-rose-100 text-rose-700"
              : snapshot.status === "DELIVERED"
                ? "bg-emerald-100 text-emerald-700"
                : "bg-orange-100 text-orange-800"
          }`}
        >
          {snapshot.status.replace(/_/g, " ")}
        </span>
      </div>

      {isCancelled ? (
        <div className="mt-2 flex items-center gap-1.5 text-rose-700">
          <XCircle className="h-4 w-4" />
          <span>Order cancelled</span>
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-5 gap-1">
          {STAGES.map((stage, idx) => {
            const done = idx <= currentIdx;
            return (
              <div key={stage.key} className="flex flex-col items-center gap-1">
                <div
                  className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-bold ${
                    done
                      ? "bg-emerald-600 text-white"
                      : "bg-slate-200 text-slate-500"
                  }`}
                >
                  {done ? <Check className="h-3 w-3" /> : idx + 1}
                </div>
                <span
                  className={`text-center text-[10px] leading-tight ${
                    done ? "font-semibold text-slate-800" : "text-slate-400"
                  }`}
                >
                  {stage.label}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-600 border-t border-orange-200/70 pt-2">
        <span>Total: ₹{snapshot.total_amount}</span>
        <span className="text-[10px] text-slate-500">
          Simulated kitchen &amp; courier demo
        </span>
        <span className="flex items-center gap-1">
          <Clock className="h-3 w-3" />
          {snapshot.status === "DELIVERED"
            ? "Delivered"
            : `ETA ~${snapshot.eta_minutes} min`}
        </span>
      </div>
    </div>
  );
}

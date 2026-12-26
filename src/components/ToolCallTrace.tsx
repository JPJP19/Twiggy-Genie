"use client";

import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  SlidersHorizontal,
} from "lucide-react";
import type { ToolInvocation } from "ai";

interface ToolCallTraceProps {
  invocations: ToolInvocation[];
}

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: "Searched safe restaurants & dishes",
  get_menu: "Checked restaurant menu",
  suggest_substitutions: "Found safe alternatives",
  add_to_cart: "Updated cart",
  view_cart: "Checked cart totals",
  preview_order: "Verified quote & guardrails",
  approve_high_value_quote: "Recorded >₹2,000 consent",
  place_order: "Placed order",
  track_order: "Checked order status",
  cancel_order: "Cancelled order",
};

export function ToolCallTrace({ invocations }: ToolCallTraceProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  if (!invocations || invocations.length === 0) return null;

  const toggle = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="mb-2.5 space-y-1.5">
      {invocations.map((inv) => {
        const isOpen = !!expandedIds[inv.toolCallId];
        const isDone = inv.state === "result";
        const resultObj =
          isDone && typeof inv.result === "object" && inv.result !== null
            ? (inv.result as Record<string, unknown>)
            : null;
        const isBlocked = resultObj?.ok === false || Boolean(resultObj?.error);
        const label = TOOL_LABELS[inv.toolName] ?? inv.toolName;

        return (
          <div
            key={inv.toolCallId}
            className="rounded-xl border border-[#EADFD0] bg-[#FAF6F0]/80 text-xs text-[#44403C]"
          >
            <button
              type="button"
              onClick={() => toggle(inv.toolCallId)}
              className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left transition-colors hover:bg-[#F5EDE1]/70"
            >
              <span className="flex items-center gap-2 font-medium">
                {!isDone ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E85A1B]" />
                ) : isBlocked ? (
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 text-[#1B4D3E]" />
                )}
                <span className="text-[11px] font-semibold text-[#1C1917]">
                  {label}
                </span>
                <code className="hidden sm:inline rounded-md bg-white/80 px-1.5 py-0.5 font-mono text-[10px] text-[#78716C] border border-[#EADFD0]">
                  {inv.toolName}
                </code>
                {isBlocked && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                    {String(resultObj?.error ?? "BLOCKED")}
                  </span>
                )}
              </span>
              <span className="inline-flex items-center gap-1 text-[10px] text-[#8A8178]">
                <SlidersHorizontal className="h-3 w-3" />
                {isOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </span>
            </button>

            {isOpen && (
              <div className="border-t border-[#EADFD0] px-3 py-2 space-y-2">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8A8178]">
                    Arguments
                  </div>
                  <pre className="mt-1 max-h-32 overflow-auto rounded-lg border border-[#EADFD0] bg-white p-2 font-mono text-[11px] text-[#44403C]">
                    {JSON.stringify(inv.args ?? {}, null, 2)}
                  </pre>
                </div>
                {isDone && (
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8A8178]">
                      Response Payload
                    </div>
                    <pre className="mt-1 max-h-48 overflow-auto rounded-lg border border-[#EADFD0] bg-white p-2 font-mono text-[11px] text-[#44403C]">
                      {JSON.stringify(inv.result, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

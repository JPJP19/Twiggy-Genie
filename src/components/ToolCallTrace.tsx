"use client";

import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Wrench,
} from "lucide-react";
import type { ToolInvocation } from "ai";

interface ToolCallTraceProps {
  invocations: ToolInvocation[];
}

export function ToolCallTrace({ invocations }: ToolCallTraceProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  if (!invocations || invocations.length === 0) return null;

  const toggle = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="mb-2 space-y-1.5">
      {invocations.map((inv) => {
        const isOpen = !!expandedIds[inv.toolCallId];
        const isDone = inv.state === "result";
        const resultObj =
          isDone && typeof inv.result === "object" && inv.result !== null
            ? (inv.result as Record<string, unknown>)
            : null;
        const isBlocked = resultObj?.ok === false || Boolean(resultObj?.error);

        return (
          <div
            key={inv.toolCallId}
            className="rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700"
          >
            <button
              type="button"
              onClick={() => toggle(inv.toolCallId)}
              className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-slate-100 rounded-lg transition-colors"
            >
              <span className="flex items-center gap-1.5 font-medium">
                {!isDone ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500" />
                ) : isBlocked ? (
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                )}
                <Wrench className="h-3 w-3 text-slate-400" />
                <code className="font-mono text-[11px] text-slate-800">
                  {inv.toolName}
                </code>
                {isBlocked && (
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                    {String(resultObj?.error ?? "BLOCKED")}
                  </span>
                )}
              </span>
              {isOpen ? (
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
              )}
            </button>

            {isOpen && (
              <div className="border-t border-slate-200 px-2.5 py-2 space-y-1.5">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Arguments
                  </div>
                  <pre className="mt-0.5 max-h-32 overflow-auto rounded bg-white p-1.5 font-mono text-[11px] text-slate-700 border border-slate-100">
                    {JSON.stringify(inv.args ?? {}, null, 2)}
                  </pre>
                </div>
                {isDone && (
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      Result
                    </div>
                    <pre className="mt-0.5 max-h-48 overflow-auto rounded bg-white p-1.5 font-mono text-[11px] text-slate-700 border border-slate-100">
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

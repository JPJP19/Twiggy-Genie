"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  MessageCircle,
  Phone,
  Send,
  ChevronDown,
  ChevronUp,
} from "lucide-react";

interface ChatMsg {
  id: string;
  sender_role: "customer" | "partner";
  sender_name: string;
  message: string;
  created_at: string;
}

const QUICK_INSTRUCTIONS = [
  "Call me on arrival",
  "Leave order at the main door",
  "I am near the main gate",
  "Please ring the doorbell once",
];

export function DeliveryChatPanel({
  orderId,
  status,
  userPhone,
  phoneVerified,
  onOpenProfile,
}: {
  orderId: string;
  status: string;
  userPhone?: string | null;
  phoneVerified?: boolean;
  onOpenProfile?: () => void;
}) {
  const [open, setOpen] = useState(status === "OUT_FOR_DELIVERY");
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [partnerName, setPartnerName] = useState("Arjun (Simulated Partner)");
  const [contactPhone, setContactPhone] = useState<string | null>(null);
  const [serverPhoneVerified, setServerPhoneVerified] = useState<boolean>(
    Boolean(phoneVerified)
  );
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMessages = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(orderId)}/delivery-chat`,
        { cache: "no-store" }
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not load partner chat.");
        return;
      }
      setMessages(data.messages || []);
      if (data.partner_name) setPartnerName(data.partner_name);
      setContactPhone(data.contact_phone ?? null);
      setServerPhoneVerified(Boolean(data.phone_verified));
      setError(null);
    } catch {
      setError("Could not load delivery chat.");
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    if (!open) return;
    loadMessages();
    const timer = setInterval(loadMessages, 8000);
    return () => clearInterval(timer);
  }, [open, loadMessages]);

  async function sendText(text: string) {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(orderId)}/delivery-chat`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: trimmed }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not send instruction.");
        return;
      }
      setMessages(data.messages || []);
      setDraft("");
    } catch {
      setError("Network error while sending message.");
    } finally {
      setSending(false);
    }
  }

  const verifiedFlag = serverPhoneVerified || Boolean(phoneVerified);
  const displayPhone = contactPhone || userPhone;
  const closed = status === "DELIVERED" || status === "CANCELLED";

  return (
    <div className="rounded-xl border border-[#DFD2C0] bg-[#FFFDF9] overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-semibold text-[#1B4D3E] hover:bg-[#F5EFE6] transition-colors"
      >
        <span className="inline-flex items-center gap-1.5">
          <MessageCircle className="h-3.5 w-3.5 text-[#E85A1B]" />
          Chat with Delivery Partner (Simulated)
          {status === "OUT_FOR_DELIVERY" && (
            <span className="rounded-full bg-[#FFF2EB] px-2 py-0.5 text-[10px] font-bold text-[#C9460E]">
              Live
            </span>
          )}
        </span>
        {open ? (
          <ChevronUp className="h-3.5 w-3.5 text-[#8A8178]" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 text-[#8A8178]" />
        )}
      </button>

      {open && (
        <div className="border-t border-[#EADFD0] p-2.5 space-y-2 bg-[#FAF6F0]">
          <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg bg-white px-2.5 py-1.5 border border-[#EADFD0] text-[10px]">
            <span className="font-semibold text-[#44403C]">
              {partnerName}
            </span>
            {verifiedFlag && displayPhone ? (
              <span className="inline-flex items-center gap-1 font-semibold text-[#1B4D3E]">
                <CheckCircle2 className="h-3 w-3" />
                Verified SMS contact: {displayPhone}
              </span>
            ) : displayPhone ? (
              <button
                type="button"
                onClick={onOpenProfile}
                className="inline-flex items-center gap-1 font-semibold text-amber-800 hover:underline"
              >
                <Phone className="h-3 w-3" />
                Contact (Unverified): {displayPhone}
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenProfile}
                className="inline-flex items-center gap-1 font-semibold text-[#C9460E] hover:underline"
              >
                <Phone className="h-3 w-3" />
                Add mobile number in Profile
              </button>
            )}
          </div>

          <div className="max-h-40 overflow-y-auto space-y-1.5 pr-0.5">
            {loading && messages.length === 0 ? (
              <p className="py-2 text-center text-[11px] text-[#8A8178]">
                Connecting to delivery chat...
              </p>
            ) : (
              messages.map((msg) => {
                const isCustomer = msg.sender_role === "customer";
                return (
                  <div
                    key={msg.id}
                    className={`flex ${isCustomer ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-xl px-2.5 py-1.5 text-[11px] leading-snug ${
                        isCustomer
                          ? "bg-[#E85A1B] text-white"
                          : "border border-[#DFD2C0] bg-white text-[#1C1917]"
                      }`}
                    >
                      <p>{msg.message}</p>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {!closed && (
            <>
              <div className="flex flex-wrap gap-1">
                {QUICK_INSTRUCTIONS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    disabled={sending}
                    onClick={() => sendText(chip)}
                    className="rounded-full border border-[#DFD2C0] bg-white px-2 py-0.5 text-[10px] font-medium text-[#44403C] hover:border-[#E85A1B] hover:text-[#C9460E] disabled:opacity-50 transition-colors"
                  >
                    {chip}
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  sendText(draft);
                }}
                className="flex gap-1.5"
              >
                <input
                  type="text"
                  maxLength={300}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Share gate code or instruction..."
                  className="flex-1 rounded-lg border border-[#DFD2C0] bg-white px-2.5 py-1.5 text-xs text-[#1C1917] placeholder:text-[#8A8178] focus:border-[#E85A1B] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || !draft.trim()}
                  className="inline-flex items-center justify-center rounded-lg bg-[#1B4D3E] px-2.5 py-1.5 text-white hover:bg-[#153D31] disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </form>
            </>
          )}

          {error && (
            <p className="text-[11px] font-medium text-rose-700">{error}</p>
          )}
        </div>
      )}
    </div>
  );
}

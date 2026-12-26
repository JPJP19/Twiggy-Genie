"use client";

import { useState } from "react";
import { CheckCircle2, Phone, ShieldCheck, X } from "lucide-react";
import type { SafeUser } from "@/lib/auth";

const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
];

const ALLERGENS = [
  "peanut",
  "dairy",
  "gluten",
  "soy",
  "egg",
  "tree_nut",
  "shellfish",
];

export function ProfileModal({
  user,
  onClose,
  onSaved,
}: {
  user: SafeUser;
  onClose: () => void;
  onSaved: (next: SafeUser) => void;
}) {
  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone ?? "");
  const [phoneVerified, setPhoneVerified] = useState(user.phoneVerified);
  const [city, setCity] = useState(user.city);
  const [address, setAddress] = useState(user.address);
  const [diet, setDiet] = useState(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(user.budget);
  const [saving, setSaving] = useState(false);
  const [otpChallengeId, setOtpChallengeId] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpMessage, setOtpMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (item: string) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  };

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          city,
          address,
          diet,
          allergens,
          budget: Number(budget) || 500,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to save profile.");
        return;
      }
      onSaved(data.user);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function handleSendPhoneOtp() {
    setError(null);
    setOtpMessage(null);
    setOtpBusy(true);
    try {
      const res = await fetch("/api/profile/verify-phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send", phone: phone.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not send verification code.");
        return;
      }
      setOtpChallengeId(data.challenge_id);
      setOtpCode("");
      setOtpMessage(data.message);
    } catch {
      setError("Network error while sending code.");
    } finally {
      setOtpBusy(false);
    }
  }

  async function handleConfirmPhoneOtp() {
    if (!otpChallengeId) return;
    setError(null);
    setOtpBusy(true);
    try {
      const res = await fetch("/api/profile/verify-phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify",
          challenge_id: otpChallengeId,
          otp: otpCode.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Invalid verification code.");
        return;
      }
      setPhone(data.user.phone ?? phone);
      setPhoneVerified(Boolean(data.user.phoneVerified));
      setOtpChallengeId(null);
      setOtpCode("");
      setOtpMessage("Mobile number confirmed for delivery partner contact.");
      onSaved(data.user);
    } catch {
      setError("Network error while verifying code.");
    } finally {
      setOtpBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1917]/45 p-4 backdrop-blur-xs">
      <div className="animate-card-in w-full max-w-lg rounded-3xl border border-[#EADFD0] bg-[#FFFDF9] p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-[#EADFD0] pb-3.5">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#EAF3EF] text-[#1B4D3E]">
              <ShieldCheck className="h-4 w-4" />
            </span>
            <div>
              <h2 className="font-display text-base font-bold text-[#1C1917]">
                Dietary &amp; Delivery Profile
              </h2>
              <p className="text-[11px] text-[#8A8178]">
                Enforced automatically across chat, menus, and checkout
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-[#8A8178] hover:bg-[#FAF6F0] hover:text-[#1C1917] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="mt-4 space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#44403C]">
                Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#44403C]">
                Default Budget (₹)
              </label>
              <input
                type="number"
                min={100}
                value={budget}
                onChange={(e) => setBudget(Number(e.target.value))}
                className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#44403C]">
                City
              </label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#44403C]">
                Diet Preference
              </label>
              <select
                value={diet}
                onChange={(e) => setDiet(e.target.value as SafeUser["diet"])}
                className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
              >
                <option value="veg">Veg</option>
                <option value="jain">Jain</option>
                <option value="eggetarian">Eggetarian</option>
                <option value="nonveg">Non-Veg</option>
              </select>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label className="block text-xs font-semibold text-[#44403C]">
                Mobile Number (for delivery partner calls)
              </label>
              {phoneVerified && phone.trim() === (user.phone ?? "") ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#EAF3EF] px-2 py-0.5 text-[10px] font-bold text-[#1B4D3E]">
                  <CheckCircle2 className="h-3 w-3" />
                  Verified
                </span>
              ) : (
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                  Needs OTP confirmation
                </span>
              )}
            </div>
            <div className="mt-1 flex gap-2">
              <div className="relative flex-1">
                <Phone className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[#8A8178]" />
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    if (e.target.value.trim() !== (user.phone ?? "")) {
                      setPhoneVerified(false);
                    }
                  }}
                  placeholder="e.g. 9876543210 or +91 9876543210"
                  className="w-full rounded-xl border border-[#DFD2C0] bg-white pl-8 pr-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                />
              </div>
              {(!phoneVerified || phone.trim() !== (user.phone ?? "")) &&
                phone.trim().length >= 8 && (
                  <button
                    type="button"
                    disabled={otpBusy}
                    onClick={handleSendPhoneOtp}
                    className="shrink-0 rounded-xl border border-[#1B4D3E] bg-[#EAF3EF] px-3 py-2 text-xs font-bold text-[#1B4D3E] hover:bg-[#DDECE5] disabled:opacity-50 transition-colors"
                  >
                    {otpBusy ? "Sending..." : "Verify via Email OTP"}
                  </button>
                )}
            </div>
            {otpChallengeId && (
              <div className="mt-2 rounded-xl border border-[#C8DDD4] bg-[#F4F9F6] p-2.5 space-y-2">
                <p className="text-[11px] text-[#1B4D3E]">
                  {otpMessage || "Enter the 6-digit code sent to your email."}
                </p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) =>
                      setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    placeholder="6-digit OTP"
                    className="flex-1 rounded-lg border border-[#C8DDD4] bg-white px-2.5 py-1.5 font-mono text-xs font-bold tracking-widest text-[#1C1917] focus:border-[#1B4D3E] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={otpBusy || otpCode.length !== 6}
                    onClick={handleConfirmPhoneOtp}
                    className="rounded-lg bg-[#1B4D3E] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
                  >
                    {otpBusy ? "Checking..." : "Confirm"}
                  </button>
                </div>
              </div>
            )}
            {!otpChallengeId && otpMessage && (
              <p className="mt-1.5 text-[11px] font-medium text-[#1B4D3E]">
                {otpMessage}
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#44403C]">
              Delivery Address
            </label>
            <input
              type="text"
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#44403C]">
              Blocked Allergens
            </label>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {ALLERGENS.map((item) => {
                const active = allergens.includes(item);
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => toggleAllergen(item)}
                    className={`rounded-full border px-3 py-1 text-xs font-semibold capitalize transition-colors ${
                      active
                        ? "border-[#E85A1B] bg-[#FFF2EB] text-[#C9460E]"
                        : "border-[#EADFD0] bg-white text-[#57534E] hover:bg-[#FAF6F0]"
                    }`}
                  >
                    {item.replace("_", " ")}
                  </button>
                );
              })}
            </div>
          </div>

          {error && (
            <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2.5 border-t border-[#EADFD0] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[#DFD2C0] bg-white px-4 py-2 text-xs font-semibold text-[#44403C] hover:bg-[#FAF6F0] transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-gradient-to-r from-[#E85A1B] to-[#D1490F] px-5 py-2 text-xs font-bold text-white shadow-xs hover:brightness-105 disabled:opacity-50 transition-all"
            >
              {saving ? "Saving..." : "Save Profile"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

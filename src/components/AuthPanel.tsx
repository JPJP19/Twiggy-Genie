"use client";

import { useState } from "react";
import {
  ArrowLeft,
  MailCheck,
  MapPin,
  ShieldCheck,
  Sparkles,
  Utensils,
} from "lucide-react";
import type { SafeUser } from "@/lib/auth";
import { TwiggyLogo } from "./TwiggyLogo";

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

const SHOWCASE_CARDS = [
  {
    src: "/images/food/biryani.jpg",
    title: "Hyderabadi Dum Biryani",
    tag: "Biryani • Aromatic",
  },
  {
    src: "/images/food/dosa.jpg",
    title: "Crispy Masala Dosa",
    tag: "South Indian • Veg",
  },
  {
    src: "/images/food/paneer.jpg",
    title: "Paneer Makhani",
    tag: "North Indian • Jain Options",
  },
  {
    src: "/images/food/seafood.jpg",
    title: "Coastal Prawn Curry",
    tag: "Seafood • Fresh",
  },
];

export function AuthPanel({
  onAuthenticated,
}: {
  onAuthenticated: (user: SafeUser) => void;
}) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [address, setAddress] = useState("");
  const [diet, setDiet] = useState("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState(500);
  const [otpChallenge, setOtpChallenge] = useState<{
    challengeId: string;
    email: string;
    message: string;
  } | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [otpNotice, setOtpNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const toggleAllergen = (item: string) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint =
        mode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const payload =
        mode === "login"
          ? {
              email,
              password,
              city,
              address: address.trim(),
            }
          : {
              email,
              password,
              name,
              city,
              address: address.trim(),
              diet,
              allergens,
              budget: Number(budget) || 500,
            };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Authentication failed");
        return;
      }
      if (data.otp_required && data.challenge_id) {
        setOtpChallenge({
          challengeId: data.challenge_id,
          email: data.email || email,
          message:
            data.message || `We sent a 6-digit verification code to ${email}.`,
        });
        setOtpCode("");
        setOtpNotice(null);
        return;
      }
      onAuthenticated(data.user);
    } catch {
      setError("Network error while signing in.");
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    if (!otpChallenge) return;
    setError(null);
    setOtpNotice(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challenge_id: otpChallenge.challengeId,
          otp: otpCode.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Invalid verification code.");
        return;
      }
      onAuthenticated(data.user);
    } catch {
      setError("Network error while verifying code.");
    } finally {
      setLoading(false);
    }
  }

  async function handleResendOtp() {
    if (!otpChallenge) return;
    setError(null);
    setOtpNotice(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/otp/resend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challenge_id: otpChallenge.challengeId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not resend code.");
        return;
      }
      setOtpNotice(data.message || "A new verification code was sent.");
    } catch {
      setError("Network error while resending code.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#FAF6F0] px-4 py-8 sm:px-6 flex items-center justify-center">
      <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-6 lg:grid-cols-12 items-center">
        {/* Left Culinary Showcase */}
        <div className="hidden lg:flex lg:col-span-6 flex-col justify-between space-y-6 pr-4">
          <div className="space-y-4">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#C8DDD4] bg-[#EAF3EF] px-3 py-1 text-xs font-bold text-[#1B4D3E]">
              <ShieldCheck className="h-3.5 w-3.5" />
              Dietary &amp; Allergen Preferences Built Into Every Bite
            </div>

            <h1 className="font-display text-4xl font-bold tracking-tight text-[#1C1917] leading-tight">
              Curated food ordering across India&apos;s favorite cities.
            </h1>
            <p className="text-sm leading-relaxed text-[#57534E]">
              Discover 120 curated kitchens and 3,000 dishes across Bengaluru,
              Mumbai, Delhi, Hyderabad, Chennai, and Pune—filtered strictly by
              your diet, spice comfort, and allergen exclusions.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {SHOWCASE_CARDS.map((card) => (
              <div
                key={card.title}
                className="group relative h-36 overflow-hidden rounded-2xl border border-[#EADFD0] bg-[#FFFDF9] shadow-xs"
              >
                <img
                  src={card.src}
                  alt={card.title}
                  className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
                <div className="absolute bottom-2.5 left-3 right-3 text-white">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#FFB48F]">
                    {card.tag}
                  </div>
                  <div className="text-xs font-bold">{card.title}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-[#57534E]">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <MapPin className="h-3.5 w-3.5 text-[#E85A1B]" />6 Cities
            </span>
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Utensils className="h-3.5 w-3.5 text-[#1B4D3E]" />
              Group Ordering &amp; Split Links
            </span>
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Sparkles className="h-3.5 w-3.5 text-[#E85A1B]" />
              Voice &amp; Photo Discovery
            </span>
          </div>
        </div>

        {/* Right Auth Card */}
        <div className="lg:col-span-6 flex justify-center">
          <div className="w-full max-w-md rounded-3xl border border-[#EADFD0] bg-[#FFFDF9] p-6 sm:p-7 shadow-lg">
            <div className="flex items-center gap-3">
              <TwiggyLogo size="lg" />
              <div>
                <h2 className="font-display text-2xl font-bold tracking-tight text-[#1C1917]">
                  Twiggy Genie
                </h2>
                <p className="text-xs text-[#57534E]">
                  Safe food ordering across 6 Indian cities
                </p>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-2 rounded-2xl bg-[#FAF6F0] p-1 text-xs font-bold border border-[#EADFD0]">
              <button
                type="button"
                onClick={() => {
                  setMode("login");
                  setOtpChallenge(null);
                  setOtpCode("");
                  setOtpNotice(null);
                  setError(null);
                }}
                className={`rounded-xl py-2 transition-all ${
                  mode === "login"
                    ? "bg-white text-[#1C1917] shadow-xs"
                    : "text-[#78716C] hover:text-[#1C1917]"
                }`}
              >
                Sign in
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("signup");
                  setOtpChallenge(null);
                  setOtpCode("");
                  setOtpNotice(null);
                  setError(null);
                }}
                className={`rounded-xl py-2 transition-all ${
                  mode === "signup"
                    ? "bg-white text-[#1C1917] shadow-xs"
                    : "text-[#78716C] hover:text-[#1C1917]"
                }`}
              >
                Create account
              </button>
            </div>

            {otpChallenge ? (
              <form onSubmit={handleVerifyOtp} className="mt-4 space-y-3.5">
                <div className="rounded-2xl border border-[#C8DDD4] bg-[#EAF3EF] p-3.5">
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white text-[#1B4D3E] shadow-2xs">
                      <MailCheck className="h-4 w-4" />
                    </span>
                    <div className="text-xs text-[#1B4D3E]">
                      <div className="font-bold">Verify your email</div>
                      <p className="mt-0.5 leading-relaxed text-[#355E51]">
                        {otpChallenge.message} Check your inbox or spam folder.
                      </p>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#44403C]">
                    6-Digit Verification Code
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    maxLength={6}
                    pattern="\d{6}"
                    value={otpCode}
                    onChange={(e) =>
                      setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    placeholder="••••••"
                    className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2.5 text-center font-mono text-lg font-bold tracking-[0.4em] text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                  />
                </div>

                {otpNotice && (
                  <p className="rounded-xl border border-[#C8DDD4] bg-[#EAF3EF] px-3 py-2 text-xs font-medium text-[#1B4D3E]">
                    {otpNotice}
                  </p>
                )}

                {error && (
                  <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={loading || otpCode.length !== 6}
                  className="w-full rounded-xl bg-gradient-to-r from-[#E85A1B] to-[#D1490F] py-2.5 text-sm font-bold text-white shadow-xs hover:brightness-105 disabled:opacity-60 transition-all"
                >
                  {loading ? "Verifying..." : "Verify Code & Continue"}
                </button>

                <div className="flex items-center justify-between text-xs">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      setOtpChallenge(null);
                      setOtpCode("");
                      setOtpNotice(null);
                      setError(null);
                    }}
                    className="inline-flex items-center gap-1 font-semibold text-[#57534E] hover:text-[#1C1917]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Change email
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={handleResendOtp}
                    className="font-semibold text-[#C9460E] hover:underline disabled:opacity-50"
                  >
                    Resend code
                  </button>
                </div>
              </form>
            ) : (
            <form onSubmit={handleSubmit} className="mt-4 space-y-3">
              {mode === "login" && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-xs font-semibold text-[#44403C]">
                      City
                    </label>
                    <select
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-2.5 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-[#44403C]">
                      Delivery Address *
                    </label>
                    <input
                      type="text"
                      required
                      minLength={5}
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="e.g. 15 Adyar Main Road"
                      className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {mode === "signup" && (
                <div>
                  <label className="block text-xs font-semibold text-[#44403C]">
                    Full name
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Priya Nair"
                    className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#44403C]">
                  Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#44403C]">
                  Password
                </label>
                <input
                  type="password"
                  required
                  minLength={mode === "signup" ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    mode === "signup"
                      ? "8+ characters with letters & numbers"
                      : "Enter your password"
                  }
                  className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                />
              </div>

              {mode === "login" && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-xs font-semibold text-[#44403C]">
                      City
                    </label>
                    <select
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-2.5 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-semibold text-[#44403C]">
                      Delivery Address *
                    </label>
                    <input
                      type="text"
                      required
                      minLength={5}
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="e.g. 15 Adyar Main Road"
                      className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {mode === "signup" && (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs font-semibold text-[#44403C]">
                        City
                      </label>
                      <select
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-2.5 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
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
                        Diet
                      </label>
                      <select
                        value={diet}
                        onChange={(e) => setDiet(e.target.value)}
                        className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-2.5 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                      >
                        <option value="veg">Veg</option>
                        <option value="jain">Jain</option>
                        <option value="eggetarian">Eggetarian</option>
                        <option value="nonveg">Non-Veg</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="col-span-2">
                      <label className="block text-xs font-semibold text-[#44403C]">
                        Delivery Address *
                      </label>
                      <input
                        type="text"
                        required
                        minLength={5}
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        placeholder="e.g. 15 Adyar Main Road"
                        className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#44403C]">
                        Budget (₹)
                      </label>
                      <input
                        type="number"
                        min={100}
                        value={budget}
                        onChange={(e) => setBudget(Number(e.target.value))}
                        className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-2.5 py-2 text-sm text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-[#44403C]">
                      Allergens to block
                    </label>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {ALLERGENS.map((item) => {
                        const active = allergens.includes(item);
                        return (
                          <button
                            key={item}
                            type="button"
                            onClick={() => toggleAllergen(item)}
                            className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize transition-colors ${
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
                </>
              )}

              {error && (
                <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-xl bg-gradient-to-r from-[#E85A1B] to-[#D1490F] py-2.5 text-sm font-bold text-white shadow-xs hover:brightness-105 disabled:opacity-60 transition-all"
              >
                {loading
                  ? "Sending verification code..."
                  : mode === "login"
                    ? "Send OTP & Sign in"
                    : "Verify Email & Create Account"}
              </button>
            </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

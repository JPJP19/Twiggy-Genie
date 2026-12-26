"use client";

import { useEffect, useState } from "react";
import {
  Briefcase,
  Check,
  Home,
  MapPin,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import type { SafeUser } from "@/lib/auth";

export interface SavedAddressItem {
  id: string;
  label: string;
  city: string;
  address: string;
  is_default: boolean;
}

const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
];

const LABEL_PRESETS = ["Home", "Work", "Other"];

export function AddressSwitcherModal({
  user,
  onClose,
  onAddressChanged,
}: {
  user: SafeUser;
  onClose: () => void;
  onAddressChanged: (nextUser: SafeUser, cartCleared: boolean) => void;
}) {
  const [addresses, setAddresses] = useState<SavedAddressItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [label, setLabel] = useState("Home");
  const [city, setCity] = useState(user.city);
  const [address, setAddress] = useState("");
  const [savingNew, setSavingNew] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/addresses", { cache: "no-store" });
        const data = await res.json();
        if (active && res.ok) {
          setAddresses(data.addresses ?? []);
        }
      } catch {
        if (active) setError("Could not load saved addresses.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function handleSelect(id: string) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/addresses/${encodeURIComponent(id)}`, {
        method: "PATCH",
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not switch address.");
        return;
      }
      setAddresses(data.addresses ?? []);
      onAddressChanged(data.user, Boolean(data.cart_cleared));
      onClose();
    } catch {
      setError("Network error while switching address.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/addresses/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not remove address.");
        return;
      }
      setAddresses(data.addresses ?? []);
    } catch {
      setError("Network error while removing address.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    setSavingNew(true);
    setError(null);
    try {
      const res = await fetch("/api/addresses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: label.trim() || "Home",
          city,
          address: address.trim(),
          make_active: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to save address.");
        return;
      }
      setAddresses(data.addresses ?? []);
      if (data.user) {
        onAddressChanged(data.user, Boolean(data.cart_cleared));
      }
      onClose();
    } catch {
      setError("Network error while adding address.");
    } finally {
      setSavingNew(false);
    }
  }

  function iconForLabel(lbl: string) {
    const low = lbl.toLowerCase();
    if (low === "home") return <Home className="h-4 w-4 text-[#E85A1B]" />;
    if (low === "work" || low === "office") {
      return <Briefcase className="h-4 w-4 text-[#1B4D3E]" />;
    }
    return <MapPin className="h-4 w-4 text-[#C9460E]" />;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1917]/45 p-4 backdrop-blur-xs">
      <div className="animate-card-in w-full max-w-lg rounded-3xl border border-[#EADFD0] bg-[#FFFDF9] p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between border-b border-[#EADFD0] pb-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#FFF2EB] text-[#E85A1B]">
              <MapPin className="h-4 w-4" />
            </span>
            <div>
              <h2 className="font-display text-base font-bold text-[#1C1917]">
                Select Delivery Location
              </h2>
              <p className="text-[11px] text-[#8A8178]">
                Switch between saved addresses or add a new delivery spot
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-[#8A8178] hover:bg-[#FAF6F0] hover:text-[#1C1917]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-2.5">
          {loading ? (
            <p className="py-4 text-center text-xs text-[#8A8178]">
              Loading saved addresses...
            </p>
          ) : (
            addresses.map((item) => {
              const isActive = item.is_default;
              return (
                <div
                  key={item.id}
                  className={`flex items-start justify-between gap-3 rounded-2xl border p-3 transition-colors ${
                    isActive
                      ? "border-[#1B4D3E] bg-[#F4F9F6]"
                      : "border-[#EADFD0] bg-white hover:border-[#DFD2C0]"
                  }`}
                >
                  <button
                    type="button"
                    disabled={busyId === item.id || isActive}
                    onClick={() => handleSelect(item.id)}
                    className="flex flex-1 items-start gap-2.5 text-left"
                  >
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#FAF6F0] border border-[#EADFD0]">
                      {iconForLabel(item.label)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-[#1C1917]">
                          {item.label}
                        </span>
                        <span className="rounded-full bg-[#FAF6F0] border border-[#EADFD0] px-2 py-0.5 text-[10px] font-semibold text-[#57534E]">
                          {item.city}
                        </span>
                        {isActive && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-[#1B4D3E] px-2 py-0.5 text-[10px] font-bold text-white">
                            <Check className="h-2.5 w-2.5" />
                            Delivering here
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-[#44403C] leading-snug">
                        {item.address}
                      </p>
                    </div>
                  </button>
                  {!isActive && addresses.length > 1 && (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => handleDelete(item.id)}
                      title="Remove saved address"
                      className="rounded-lg p-1.5 text-[#8A8178] hover:bg-rose-50 hover:text-rose-600 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>

        {!showAddForm ? (
          <button
            type="button"
            onClick={() => setShowAddForm(true)}
            className="mt-4 flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#E85A1B] bg-[#FFF8F4] py-2.5 text-xs font-bold text-[#C9460E] hover:bg-[#FFF2EB] transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            Add New Delivery Address
          </button>
        ) : (
          <form
            onSubmit={handleAdd}
            className="mt-4 rounded-2xl border border-[#EADFD0] bg-[#FAF6F0] p-3.5 space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#1C1917]">
                New Address
              </span>
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="text-[11px] font-semibold text-[#57534E] hover:text-[#1C1917]"
              >
                Cancel
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {LABEL_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setLabel(preset)}
                  className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors ${
                    label === preset
                      ? "border-[#E85A1B] bg-[#FFF2EB] text-[#C9460E]"
                      : "border-[#DFD2C0] bg-white text-[#57534E]"
                  }`}
                >
                  {preset}
                </button>
              ))}
              <input
                type="text"
                maxLength={30}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Custom label"
                className="w-28 rounded-full border border-[#DFD2C0] bg-white px-2.5 py-1 text-[11px] text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-semibold text-[#44403C]">
                  City
                </label>
                <select
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-2.5 py-2 text-xs text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                >
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-semibold text-[#44403C]">
                  Full Delivery Address *
                </label>
                <input
                  type="text"
                  required
                  minLength={5}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="House/Flat no, Street, Landmark"
                  className="mt-1 w-full rounded-xl border border-[#DFD2C0] bg-white px-3 py-2 text-xs text-[#1C1917] focus:border-[#E85A1B] focus:outline-none"
                />
              </div>
            </div>

            <p className="text-[10.5px] text-[#8A8178]">
              Note: Switching to a different city clears any cart items from the previous city.
            </p>

            <button
              type="submit"
              disabled={savingNew}
              className="w-full rounded-xl bg-gradient-to-r from-[#E85A1B] to-[#D1490F] py-2 text-xs font-bold text-white shadow-xs hover:brightness-105 disabled:opacity-50"
            >
              {savingNew ? "Saving & Switching..." : "Save & Deliver Here"}
            </button>
          </form>
        )}

        {error && (
          <p className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

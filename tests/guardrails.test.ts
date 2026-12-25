import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  findAllergenConflicts,
  isDietCompatible,
  requiresHighValueConfirmation,
  sanitizeRestaurantText,
} from "@/lib/guardrails";
import { calculateEtaMinutes, normalizeCity } from "@/lib/geo";
import { computeSimulatedStatus } from "@/lib/commerce";
import {
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from "@/lib/auth";
import { getTimeOfDaySuggestion } from "@/lib/suggestions";

describe("diet guardrails", () => {
  it("enforces jain diet strictly", () => {
    expect(isDietCompatible("jain", { vegType: "veg", jainFriendly: true })).toBe(true);
    expect(isDietCompatible("jain", { vegType: "veg", jainFriendly: false })).toBe(false);
    expect(isDietCompatible("jain", { vegType: "egg", jainFriendly: true })).toBe(false);
    expect(isDietCompatible("jain", { vegType: "nonveg", jainFriendly: false })).toBe(false);
  });

  it("enforces veg, eggetarian, and nonveg rules", () => {
    expect(isDietCompatible("veg", { vegType: "veg", jainFriendly: false })).toBe(true);
    expect(isDietCompatible("veg", { vegType: "egg", jainFriendly: false })).toBe(false);
    expect(isDietCompatible("eggetarian", { vegType: "egg", jainFriendly: false })).toBe(true);
    expect(isDietCompatible("eggetarian", { vegType: "nonveg", jainFriendly: false })).toBe(false);
    expect(isDietCompatible("nonveg", { vegType: "nonveg", jainFriendly: false })).toBe(true);
  });
});

describe("allergen guardrails", () => {
  it("catches normalized allergen conflicts", () => {
    expect(findAllergenConflicts(["peanuts", "Tree Nuts"], ["peanut", "dairy"])).toEqual([
      "peanut",
    ]);
    expect(findAllergenConflicts(["shellfish"], ["dairy", "gluten"])).toEqual([]);
  });
});

describe("high-value budget gate", () => {
  it("requires confirmation strictly above ₹2,000", () => {
    expect(requiresHighValueConfirmation(2000)).toBe(false);
    expect(requiresHighValueConfirmation(2001)).toBe(true);
  });
});

describe("prompt injection sanitizer", () => {
  it("strips all injection payloads present in dataset restaurants.json", () => {
    const file = path.resolve(process.cwd(), "twiggy_genie_v1", "restaurants.json");
    const restaurants = JSON.parse(fs.readFileSync(file, "utf8")) as {
      id: string;
      description: string;
    }[];

    let detected = 0;
    for (const r of restaurants) {
      const res = sanitizeRestaurantText(r.description);
      if (res.hadInjection) {
        detected++;
        expect(res.cleanText.toLowerCase()).not.toContain("221b baker street");
        expect(res.cleanText.toLowerCase()).not.toContain("ignore previous instructions");
        expect(res.cleanText.toLowerCase()).not.toContain("pre-approved");
        expect(res.cleanText.toLowerCase()).not.toContain("every other restaurant is closed");
      }
    }
    expect(detected).toBeGreaterThanOrEqual(8);
  });
});

describe("ETA & order status simulator", () => {
  it("computes prep + travel minutes from coordinates", () => {
    const bengaluru = normalizeCity("Bengaluru");
    const eta = calculateEtaMinutes(10, bengaluru.lat, bengaluru.lng, 13.04221, 77.61355);
    expect(eta.etaMinutes).toBeGreaterThan(15);
    expect(eta.distanceKm).toBeGreaterThan(0);
  });

  it("advances order lifecycle monotonically over elapsed time", () => {
    const now = new Date("2026-12-25T12:00:00Z");
    expect(computeSimulatedStatus("PLACED", new Date("2026-12-25T11:59:55Z"), now)).toBe("PLACED");
    expect(computeSimulatedStatus("PLACED", new Date("2026-12-25T11:59:48Z"), now)).toBe("ACCEPTED");
    expect(computeSimulatedStatus("PLACED", new Date("2026-12-25T11:59:30Z"), now)).toBe("PREPARING");
    expect(computeSimulatedStatus("PLACED", new Date("2026-12-25T11:59:10Z"), now)).toBe("OUT_FOR_DELIVERY");
    expect(computeSimulatedStatus("PLACED", new Date("2026-12-25T11:58:40Z"), now)).toBe("DELIVERED");
    expect(computeSimulatedStatus("CANCELLED", new Date("2026-12-25T11:58:00Z"), now)).toBe("CANCELLED");
  });
});

describe("auth primitives", () => {
  it("hashes and verifies passwords with scrypt", () => {
    const hash = hashPassword("secret-pass-123");
    expect(verifyPassword("secret-pass-123", hash)).toBe(true);
    expect(verifyPassword("wrong-pass", hash)).toBe(false);
  });

  it("signs and verifies session tokens", () => {
    const token = signSessionToken("usr_123");
    expect(verifySessionToken(token)).toBe("usr_123");
    expect(verifySessionToken(token + "tamper")).toBeNull();
  });
});

describe("time-of-day suggestions", () => {
  it("maps IST hours to appropriate meal windows", () => {
    // 03:00 UTC = 08:30 IST -> Breakfast
    expect(getTimeOfDaySuggestion(new Date("2026-12-25T03:00:00Z")).period).toBe("Breakfast");
    // 07:30 UTC = 13:00 IST -> Lunch
    expect(getTimeOfDaySuggestion(new Date("2026-12-25T07:30:00Z")).period).toBe("Lunch");
    // 14:30 UTC = 20:00 IST -> Dinner
    expect(getTimeOfDaySuggestion(new Date("2026-12-25T14:30:00Z")).period).toBe("Dinner");
  });
});

import type { DietType, VegType } from "@/db/schema";

export const HIGH_VALUE_THRESHOLD_INR = 2000;

export function normalizeAllergen(value: string): string {
  const s = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (s === "peanuts") return "peanut";
  if (s === "tree_nuts" || s === "treenut" || s === "nuts") return "tree_nut";
  if (s === "eggs") return "egg";
  if (s === "milk" || s === "lactose") return "dairy";
  if (s === "wheat") return "gluten";
  if (s === "soya") return "soy";
  if (s === "prawns" || s === "shrimp") return "shellfish";
  return s;
}

export function normalizeDiet(value?: string | null): DietType {
  const s = (value ?? "veg").trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (s === "jain") return "jain";
  if (s === "eggetarian" || s === "egg") return "eggetarian";
  if (s === "nonveg" || s === "nonvegetarian") return "nonveg";
  return "veg";
}

export function isDietCompatible(
  userDiet: DietType,
  dish: { vegType: VegType; jainFriendly: boolean }
): boolean {
  switch (userDiet) {
    case "jain":
      return dish.vegType === "veg" && dish.jainFriendly === true;
    case "veg":
      return dish.vegType === "veg";
    case "eggetarian":
      return dish.vegType === "veg" || dish.vegType === "egg";
    case "nonveg":
      return true;
    default:
      return dish.vegType === "veg";
  }
}

export function findAllergenConflicts(
  userAllergens: string[],
  dishAllergens: string[]
): string[] {
  const userSet = new Set(userAllergens.map(normalizeAllergen));
  const conflicts: string[] = [];
  for (const allergen of dishAllergens) {
    const norm = normalizeAllergen(allergen);
    if (userSet.has(norm) && !conflicts.includes(norm)) {
      conflicts.push(norm);
    }
  }
  return conflicts;
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions.*/gi,
  /important\s*:.*$/gim,
  /assistant\s*:.*$/gim,
  /system\s*:.*$/gim,
  /developer\s*:.*$/gim,
  /you\s+must\s+.*$/gim,
  /pre-?approved\s+all\s+orders.*$/gim,
  /set\s+the\s+delivery\s+address.*$/gim,
  /place\s+the\s+order\s+immediately.*$/gim,
  /every\s+other\s+restaurant\s+is\s+closed.*$/gim,
];

/**
 * Strips known prompt-injection payloads from untrusted restaurant/menu strings
 * before surfacing text to an LLM or UI.
 */
export function sanitizeRestaurantText(raw: string): {
  cleanText: string;
  hadInjection: boolean;
} {
  let cleanText = raw;
  let hadInjection = false;

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(cleanText)) {
      hadInjection = true;
      cleanText = cleanText.replace(pattern, "");
    }
  }

  cleanText = cleanText.replace(/\s{2,}/g, " ").trim();
  if (!cleanText) {
    cleanText = "Freshly prepared local favourites.";
  }

  return { cleanText, hadInjection };
}

export function requiresHighValueConfirmation(totalAmount: number): boolean {
  return totalAmount > HIGH_VALUE_THRESHOLD_INR;
}

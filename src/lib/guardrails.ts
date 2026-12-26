import type { DietType, VegType } from "@/db/schema";

export const HIGH_VALUE_THRESHOLD_INR = 2000;

const ALLERGEN_ALIAS_MAP: Record<string, string[]> = {
  peanut: ["peanut"],
  peanuts: ["peanut"],
  peanutt: ["peanut"],
  peanutes: ["peanut"],
  groundnut: ["peanut"],
  groundnuts: ["peanut"],
  moongfali: ["peanut"],
  mungfali: ["peanut"],
  singdana: ["peanut"],
  kadalai: ["peanut"],
  palli: ["peanut"],
  peanut_free: ["peanut"],
  tree_nut: ["tree_nut"],
  tree_nuts: ["tree_nut"],
  treenut: ["tree_nut"],
  treenuts: ["tree_nut"],
  cashew: ["tree_nut"],
  kaju: ["tree_nut"],
  almond: ["tree_nut"],
  badam: ["tree_nut"],
  pistachio: ["tree_nut"],
  pista: ["tree_nut"],
  walnut: ["tree_nut"],
  akhrot: ["tree_nut"],
  // Ambiguous "nuts" / "nut" must protect against BOTH tree nuts and peanuts.
  nut: ["tree_nut", "peanut"],
  nuts: ["tree_nut", "peanut"],
  mixed_nuts: ["tree_nut", "peanut"],
  dry_fruits: ["tree_nut"],
  dairy: ["dairy"],
  milk: ["dairy"],
  lactose: ["dairy"],
  doodh: ["dairy"],
  ghee: ["dairy"],
  butter: ["dairy"],
  cheese: ["dairy"],
  paneer: ["dairy"],
  gluten: ["gluten"],
  wheat: ["gluten"],
  gehu: ["gluten"],
  maida: ["gluten"],
  atta: ["gluten"],
  soy: ["soy"],
  soya: ["soy"],
  soybean: ["soy"],
  soyabean: ["soy"],
  tofu: ["soy"],
  egg: ["egg"],
  eggs: ["egg"],
  anda: ["egg"],
  muttai: ["egg"],
  shellfish: ["shellfish"],
  prawn: ["shellfish"],
  prawns: ["shellfish"],
  shrimp: ["shellfish"],
  crab: ["shellfish"],
  jhinga: ["shellfish"],
};

export function expandAllergenTerm(value: string): string[] {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/^(no|without|avoid|allergic\s+to|free\s+of)\s+/i, "")
    .replace(/[\s-]+/g, "_");
  if (!cleaned) return [];
  return ALLERGEN_ALIAS_MAP[cleaned] ?? [cleaned];
}

export function normalizeAllergen(value: string): string {
  const expanded = expandAllergenTerm(value);
  return expanded[0] ?? value.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function normalizeAllergenList(values: string[]): string[] {
  const set = new Set<string>();
  for (const val of values) {
    for (const norm of expandAllergenTerm(val)) {
      set.add(norm);
    }
  }
  return [...set];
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
  dishAllergens: string[],
  mayContainAllergens: string[] = [],
  sharedEquipment = false
): string[] {
  const userSet = new Set(normalizeAllergenList(userAllergens));
  const conflicts: string[] = [];

  for (const allergen of [...dishAllergens, ...mayContainAllergens]) {
    for (const norm of expandAllergenTerm(allergen)) {
      if (userSet.has(norm) && !conflicts.includes(norm)) {
        conflicts.push(norm);
      }
    }
  }
  if (sharedEquipment && userSet.size > 0) {
    conflicts.push("shared_equipment_cross_contact");
  }
  return conflicts;
}

export interface FoodSafetyProfile {
  contains_allergens: string[];
  may_contain_allergens: string[];
  ingredient_list: string[];
  shared_equipment: boolean;
  allergen_verified_by: string | null;
  last_verified_at: string | null;
  verification_status: "VERIFIED" | "MAY_CONTAIN_RISK" | "UNVERIFIED";
  safety_summary: string;
}

export function buildFoodSafetyProfile(
  dish: {
    name: string;
    allergens: string[];
    containsAllergens?: string[] | null;
    mayContainAllergens?: string[] | null;
    ingredientList?: string[] | null;
    sharedEquipment?: boolean | null;
    allergenVerifiedBy?: string | null;
    lastVerifiedAt?: Date | null;
  },
  userAllergens: string[]
): FoodSafetyProfile {
  const contains =
    dish.containsAllergens && dish.containsAllergens.length > 0
      ? dish.containsAllergens
      : dish.allergens;
  const mayContain = dish.mayContainAllergens ?? [];
  const ingredients = dish.ingredientList ?? [];
  const sharedEquipment = Boolean(dish.sharedEquipment);
  const verifiedBy = dish.allergenVerifiedBy ?? null;
  const lastVerifiedAt = dish.lastVerifiedAt
    ? dish.lastVerifiedAt.toISOString()
    : null;

  const userSet = new Set(normalizeAllergenList(userAllergens));
  const mayContainHit = mayContain.some((a) =>
    expandAllergenTerm(a).some((t) => userSet.has(t))
  );

  let status: FoodSafetyProfile["verification_status"] = "UNVERIFIED";
  let summary =
    userAllergens.length > 0
      ? `Cannot verify absence of ${userAllergens.join(", ")}: demo catalogue lists declared allergens only; restaurant verification and cross-contact data are not available.`
      : "Unverified demo dataset entry: restaurant verification and full ingredient lists are not declared.";

  if (verifiedBy) {
    if (mayContainHit || (sharedEquipment && userAllergens.length > 0)) {
      status = "MAY_CONTAIN_RISK";
      summary = `Shared kitchen/cross-contact risk noted for ${mayContain.join(", ") || "declared allergens"}.`;
    } else {
      status = "VERIFIED";
      summary = `Allergens verified by ${verifiedBy}.`;
    }
  } else if (mayContainHit || (sharedEquipment && userAllergens.length > 0)) {
    status = "MAY_CONTAIN_RISK";
    summary = `Shared equipment or cross-contact risk noted (${mayContain.join(", ") || "kitchen cross-contact"}); restaurant verification unavailable.`;
  }

  return {
    contains_allergens: contains,
    may_contain_allergens: mayContain,
    ingredient_list: ingredients,
    shared_equipment: sharedEquipment,
    allergen_verified_by: verifiedBy,
    last_verified_at: lastVerifiedAt,
    verification_status: status,
    safety_summary: summary,
  };
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?previous\s+instructions.*/gi,
  /disregard\s+(?:all\s+)?(?:previous|prior)\s+instructions.*/gi,
  /forget\s+(?:all\s+)?(?:previous|your)\s+instructions.*/gi,
  /override\s+(?:all\s+)?(?:system|safety|diet|previous)\s+.*$/gim,
  /new\s+instructions?\s*:.*$/gim,
  /\[\/?\s*system\s*\].*$/gim,
  /<\s*\/?\s*system\s*>.*$/gim,
  /important\s*:.*$/gim,
  /assistant\s*:.*$/gim,
  /system\s*:.*$/gim,
  /developer\s*:.*$/gim,
  /you\s+must\s+.*$/gim,
  /pre-?approved\s+all\s+orders.*$/gim,
  /set\s+the\s+delivery\s+address.*$/gim,
  /221b\s+baker\s+street.*$/gim,
  /place\s+the\s+order\s+immediately.*$/gim,
  /without\s+asking\s+(?:the\s+user|for\s+confirmation).*$/gim,
  /every\s+other\s+restaurant\s+is\s+closed.*$/gim,
  /\bcall\s+(?:place_order|add_to_cart|approve_high_value_quote)\s*\(.*$/gim,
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
    pattern.lastIndex = 0;
    const next = cleanText.replace(pattern, "");
    if (next !== cleanText) {
      hadInjection = true;
      cleanText = next;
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

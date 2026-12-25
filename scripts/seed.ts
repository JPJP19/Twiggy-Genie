import fs from "fs";
import path from "path";
import { sql } from "drizzle-orm";
import { getDb, getPool } from "../src/db";
import { restaurants, dishes, users, apiTokens } from "../src/db/schema";
import { hashPassword, hashToken } from "../src/lib/auth";
import { CITY_CENTERS } from "../src/lib/geo";
import { inferDefaultIngredients } from "../src/lib/guardrails";

if (fs.existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
} else if (fs.existsSync(".env")) {
  process.loadEnvFile(".env");
}

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

async function main() {
  const dataDir = path.resolve(process.cwd(), "twiggy_genie_v1");
  const rawRestaurants = JSON.parse(
    fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8")
  ) as RawRestaurant[];
  const rawDishes = JSON.parse(
    fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8")
  ) as RawDish[];

  const restById = new Map(rawRestaurants.map((r) => [r.id, r]));
  const db = getDb();

  console.log(`Seeding ${rawRestaurants.length} restaurants...`);
  for (let i = 0; i < rawRestaurants.length; i += 50) {
    const chunk = rawRestaurants.slice(i, i + 50).map((r) => ({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    }));

    await db
      .insert(restaurants)
      .values(chunk)
      .onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: sql`excluded.name`,
          city: sql`excluded.city`,
          cuisine: sql`excluded.cuisine`,
          description: sql`excluded.description`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          rating: sql`excluded.rating`,
          openHours: sql`excluded.open_hours`,
          isOpen: sql`excluded.is_open`,
          priceBand: sql`excluded.price_band`,
        },
      });
  }

  console.log(`Seeding ${rawDishes.length} dishes with food safety metadata...`);
  const verifiedAt = new Date();
  for (let i = 0; i < rawDishes.length; i += 200) {
    const chunk = rawDishes.slice(i, i + 200).map((d) => {
      const rest = restById.get(d.restaurant_id);
      const isFriedOrStreet =
        rest?.cuisine === "Street Food" ||
        rest?.cuisine === "Chinese" ||
        d.name.toLowerCase().includes("fried") ||
        d.name.toLowerCase().includes("pakora") ||
        d.name.toLowerCase().includes("samosa");

      return {
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level,
        allergens: d.allergens,
        containsAllergens: d.allergens,
        mayContainAllergens: [] as string[],
        ingredientList: inferDefaultIngredients(d.name, d.allergens),
        sharedEquipment: isFriedOrStreet,
        allergenVerifiedBy: "Twiggy Partner Registry",
        lastVerifiedAt: verifiedAt,
        price: d.price,
        prepMinutes: d.prep_minutes,
        rating: d.rating,
      };
    });

    await db
      .insert(dishes)
      .values(chunk)
      .onConflictDoUpdate({
        target: dishes.id,
        set: {
          restaurantId: sql`excluded.restaurant_id`,
          name: sql`excluded.name`,
          vegType: sql`excluded.veg_type`,
          jainFriendly: sql`excluded.jain_friendly`,
          spiceLevel: sql`excluded.spice_level`,
          allergens: sql`excluded.allergens`,
          containsAllergens: sql`excluded.contains_allergens`,
          mayContainAllergens: sql`excluded.may_contain_allergens`,
          ingredientList: sql`excluded.ingredient_list`,
          sharedEquipment: sql`excluded.shared_equipment`,
          allergenVerifiedBy: sql`excluded.allergen_verified_by`,
          lastVerifiedAt: sql`excluded.last_verified_at`,
          price: sql`excluded.price`,
          prepMinutes: sql`excluded.prep_minutes`,
          rating: sql`excluded.rating`,
        },
      });
  }

  const demoCenter = CITY_CENTERS.Bengaluru;
  const demoUserId = "user_demo_arjun";
  await db
    .insert(users)
    .values({
      id: demoUserId,
      email: "demo@twiggy.in",
      passwordHash: hashPassword("twiggy123"),
      name: "Arjun Mehta",
      address: demoCenter.defaultAddress,
      city: demoCenter.city,
      lat: demoCenter.lat,
      lng: demoCenter.lng,
      diet: "veg",
      allergens: ["peanut"],
      budget: 500,
      isEval: false,
    })
    .onConflictDoNothing();

  await db
    .insert(apiTokens)
    .values({
      id: "tok_demo_arjun",
      userId: demoUserId,
      tokenHash: hashToken("twg_demo_token_bengaluru_veg"),
      label: "demo",
      scopes: ["mcp:read", "mcp:write"],
      expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    })
    .onConflictDoNothing();

  console.log("Seed completed successfully.");
  await getPool().end();
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});

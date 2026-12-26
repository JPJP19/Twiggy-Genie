import { normalizeCity } from "./geo";

export interface MealWindowSuggestion {
  period: string;
  greeting: string;
  recommendedCuisines: string[];
  prompts: string[];
}

export type WeatherCondition = "rainy" | "hot" | "cool" | "pleasant";

export interface WeatherContext {
  city: string;
  temperatureC: number;
  weatherCode: number;
  condition: WeatherCondition;
  label: string;
  headline: string;
  recommendedCuisines: string[];
  prompts: string[];
  source: "open_meteo" | "fallback";
}

export function getTimeOfDaySuggestion(now = new Date()): MealWindowSuggestion {
  // Convert to IST (UTC+5:30)
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const istHour = new Date(istMs).getUTCHours();

  if (istHour >= 6 && istHour < 11) {
    return {
      period: "Breakfast",
      greeting: "Good morning! Light South Indian tiffins and healthy bowls are popular right now.",
      recommendedCuisines: ["South Indian", "Healthy"],
      prompts: [
        "Light South Indian breakfast under ₹250",
        "Healthy breakfast option that arrives fast",
      ],
    };
  }
  if (istHour >= 11 && istHour < 16) {
    return {
      period: "Lunch",
      greeting: "Lunchtime! Fast meals, biryani combos, and thalis deliver quickest right now.",
      recommendedCuisines: ["North Indian", "Biryani", "South Indian"],
      prompts: [
        "Order something spicy under ₹300 that arrives in 30 minutes",
        "Quick lunch meal under ₹350",
      ],
    };
  }
  if (istHour >= 16 && istHour < 19) {
    return {
      period: "Evening Snacks",
      greeting: "Chai-time cravings! Street food and desserts are trending this evening.",
      recommendedCuisines: ["Street Food", "Desserts", "Chinese"],
      prompts: [
        "Evening street food snack under ₹200",
        "Sweet dessert under ₹180",
      ],
    };
  }
  if (istHour >= 19 && istHour < 23) {
    return {
      period: "Dinner",
      greeting: "Dinner hours! North Indian curries, biryani, and Chinese favourites are open.",
      recommendedCuisines: ["North Indian", "Biryani", "Chinese"],
      prompts: [
        "Dinner under ₹350 that arrives fast",
        "Spicy dinner option under ₹300",
      ],
    };
  }
  return {
    period: "Late Night",
    greeting: "Late-night cravings! Let's check which kitchens are still open near you.",
    recommendedCuisines: ["Biryani", "Desserts", "Street Food"],
    prompts: [
      "What open restaurants are delivering right now?",
      "Late-night dessert spot that is open",
    ],
  };
}

export function classifyWeatherCode(
  weatherCode: number,
  temperatureC: number,
  city: string
): Omit<WeatherContext, "source"> {
  const tempRounded = Math.round(temperatureC);
  const isRainy =
    (weatherCode >= 51 && weatherCode <= 67) ||
    (weatherCode >= 80 && weatherCode <= 82) ||
    weatherCode >= 95;

  if (isRainy) {
    return {
      city,
      temperatureC: tempRounded,
      weatherCode,
      condition: "rainy",
      label: `Rainy • ${tempRounded}°C`,
      headline: `Rainy weather in ${city} — piping-hot biryani, spicy noodles, and crispy snacks hit the spot.`,
      recommendedCuisines: ["Biryani", "Chinese", "Street Food"],
      prompts: [
        "Warm spicy meal for rainy weather under ₹300",
        "Crispy street food snack under ₹220",
      ],
    };
  }

  if (tempRounded >= 32) {
    return {
      city,
      temperatureC: tempRounded,
      weatherCode,
      condition: "hot",
      label: `Warm • ${tempRounded}°C`,
      headline: `Warm day in ${city} (${tempRounded}°C) — light South Indian tiffins, healthy bowls, and cool desserts feel refreshing.`,
      recommendedCuisines: ["Healthy", "South Indian", "Desserts"],
      prompts: [
        "Light healthy meal for warm weather under ₹280",
        "Refreshing dessert under ₹200",
      ],
    };
  }

  if (tempRounded <= 22) {
    return {
      city,
      temperatureC: tempRounded,
      weatherCode,
      condition: "cool",
      label: `Cool • ${tempRounded}°C`,
      headline: `Cool weather in ${city} (${tempRounded}°C) — rich North Indian curries and hot biryani warm you right up.`,
      recommendedCuisines: ["North Indian", "Biryani", "Chinese"],
      prompts: [
        "Warm North Indian curry meal under ₹350",
        "Hot spicy fried rice or noodles under ₹300",
      ],
    };
  }

  return {
    city,
    temperatureC: tempRounded,
    weatherCode,
    condition: "pleasant",
    label: `Pleasant • ${tempRounded}°C`,
    headline: `Pleasant ${tempRounded}°C in ${city} — explore top-rated kitchens near you.`,
    recommendedCuisines: ["South Indian", "North Indian", "Biryani"],
    prompts: ["Top-rated dishes near me under ₹300"],
  };
}

const weatherCache = new Map<
  string,
  { expiresAt: number; value: WeatherContext }
>();
const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;

export async function getLiveWeatherSuggestion(
  city: string,
  lat?: number,
  lng?: number
): Promise<WeatherContext | null> {
  const normalized = normalizeCity(city);
  const cacheKey = normalized.city.toLowerCase();
  const cached = weatherCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const targetLat = typeof lat === "number" && Number.isFinite(lat) ? lat : normalized.lat;
  const targetLng = typeof lng === "number" && Number.isFinite(lng) ? lng : normalized.lng;

  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${targetLat.toFixed(4)}&longitude=${targetLng.toFixed(4)}&current=temperature_2m,weather_code`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      current?: { temperature_2m?: number; weather_code?: number };
    };
    const temp = data.current?.temperature_2m;
    const code = data.current?.weather_code;
    if (typeof temp !== "number" || typeof code !== "number") {
      return null;
    }

    const classified = classifyWeatherCode(code, temp, normalized.city);
    const context: WeatherContext = {
      ...classified,
      source: "open_meteo",
    };
    weatherCache.set(cacheKey, {
      expiresAt: Date.now() + WEATHER_CACHE_TTL_MS,
      value: context,
    });
    return context;
  } catch {
    return null;
  }
}

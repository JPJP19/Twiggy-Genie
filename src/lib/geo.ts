import crypto from "crypto";

export interface CityCenter {
  city: string;
  lat: number;
  lng: number;
  defaultAddress: string;
}

export const CITY_CENTERS: Record<string, CityCenter> = {
  Bengaluru: {
    city: "Bengaluru",
    lat: 12.9716,
    lng: 77.5946,
    defaultAddress: "12 MG Road, Indiranagar, Bengaluru",
  },
  Mumbai: {
    city: "Mumbai",
    lat: 19.076,
    lng: 72.8777,
    defaultAddress: "42 Linking Road, Bandra West, Mumbai",
  },
  Delhi: {
    city: "Delhi",
    lat: 28.6139,
    lng: 77.209,
    defaultAddress: "18 Connaught Place, New Delhi",
  },
  Hyderabad: {
    city: "Hyderabad",
    lat: 17.385,
    lng: 78.4867,
    defaultAddress: "74 Jubilee Hills Road No. 36, Hyderabad",
  },
  Chennai: {
    city: "Chennai",
    lat: 13.0827,
    lng: 80.2707,
    defaultAddress: "25 Cathedral Road, Gopalapuram, Chennai",
  },
  Pune: {
    city: "Pune",
    lat: 18.5204,
    lng: 73.8567,
    defaultAddress: "9 Koregaon Park Lane 5, Pune",
  },
};

const LOCALITY_COORDS: Record<string, { lat: number; lng: number }> = {
  // Bengaluru
  indiranagar: { lat: 12.9784, lng: 77.6408 },
  koramangala: { lat: 12.9352, lng: 77.6245 },
  whitefield: { lat: 12.9698, lng: 77.75 },
  hsr: { lat: 12.9116, lng: 77.6389 },
  jayanagar: { lat: 12.9299, lng: 77.5824 },
  "mg road": { lat: 12.9756, lng: 77.6066 },
  "electronic city": { lat: 12.8452, lng: 77.6602 },
  // Chennai
  adyar: { lat: 13.0012, lng: 80.2565 },
  "t nagar": { lat: 13.0418, lng: 80.2341 },
  "t. nagar": { lat: 13.0418, lng: 80.2341 },
  velachery: { lat: 12.9815, lng: 80.218 },
  "anna nagar": { lat: 13.085, lng: 80.2101 },
  guindy: { lat: 13.0067, lng: 80.2206 },
  "rajiv gandhi": { lat: 12.9901, lng: 80.2425 },
  omr: { lat: 12.9249, lng: 80.2298 },
  gopalapuram: { lat: 13.0493, lng: 80.2571 },
  // Mumbai
  bandra: { lat: 19.0596, lng: 72.8295 },
  andheri: { lat: 19.1136, lng: 72.8697 },
  powai: { lat: 19.1176, lng: 72.906 },
  colaba: { lat: 18.9067, lng: 72.8147 },
  dadar: { lat: 19.0178, lng: 72.8478 },
  // Hyderabad
  "jubilee hills": { lat: 17.4326, lng: 78.4071 },
  "banjara hills": { lat: 17.4156, lng: 78.4347 },
  gachibowli: { lat: 17.4401, lng: 78.3489 },
  madhapur: { lat: 17.4486, lng: 78.3908 },
  // Delhi
  "connaught place": { lat: 28.6315, lng: 77.2167 },
  "hauz khas": { lat: 28.5494, lng: 77.2001 },
  dwarka: { lat: 28.5921, lng: 77.046 },
  saket: { lat: 28.5245, lng: 77.2066 },
  rohini: { lat: 28.7495, lng: 77.0565 },
  // Pune
  "koregaon park": { lat: 18.5362, lng: 73.894 },
  baner: { lat: 18.559, lng: 73.7868 },
  kothrud: { lat: 18.5074, lng: 73.8077 },
  hinjewadi: { lat: 18.5913, lng: 73.7389 },
  "viman nagar": { lat: 18.5679, lng: 73.9143 },
};

export function normalizeCity(input?: string | null): CityCenter {
  if (!input) return CITY_CENTERS.Bengaluru;
  const trimmed = input.trim().toLowerCase();
  if (trimmed === "bangalore") return CITY_CENTERS.Bengaluru;
  const found = Object.values(CITY_CENTERS).find(
    (c) => c.city.toLowerCase() === trimmed
  );
  return found ?? CITY_CENTERS.Bengaluru;
}

/**
 * Approximates sub-city coordinates using a curated locality coordinate table
 * and a deterministic hash-based city offset when no locality matches.
 * This is an estimate for demo distance/ETA calculations, not a live geocoding API.
 */
export function geocodeAddress(
  cityInput: string,
  addressInput?: string | null
): {
  lat: number;
  lng: number;
  geocodeSource: "locality_lookup" | "estimated_city_offset" | "city_center";
} {
  const center = normalizeCity(cityInput);
  if (!addressInput || !addressInput.trim()) {
    return { lat: center.lat, lng: center.lng, geocodeSource: "city_center" };
  }

  const normalized = addressInput.trim().toLowerCase();
  for (const [locality, coords] of Object.entries(LOCALITY_COORDS)) {
    if (normalized.includes(locality)) {
      return {
        lat: coords.lat,
        lng: coords.lng,
        geocodeSource: "locality_lookup",
      };
    }
  }

  const digest = crypto.createHash("sha256").update(normalized).digest();
  const latOffset = ((digest[0] / 255) - 0.5) * 0.08;
  const lngOffset = ((digest[1] / 255) - 0.5) * 0.08;
  return {
    lat: Number((center.lat + latOffset).toFixed(5)),
    lng: Number((center.lng + lngOffset).toFixed(5)),
    geocodeSource: "estimated_city_offset",
  };
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function getAsiaKolkataMinutesOfDay(now = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

/**
 * Estimates road distance using urban tortuosity (~1.35x straight-line km)
 * and Asia/Kolkata (IST) peak-hour traffic multiplier.
 */
export function calculateEtaMinutes(
  prepMinutes: number,
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number,
  now = new Date()
): {
  etaMinutes: number;
  distanceKm: number;
  roadDistanceKm: number;
  travelMinutes: number;
  trafficCondition: "peak" | "normal";
  isEstimate: true;
} {
  const straightKm = haversineKm(userLat, userLng, restLat, restLng);
  const roadDistanceKm = Number((straightKm * 1.35).toFixed(2));

  const minsOfDay = getAsiaKolkataMinutesOfDay(now);
  const isPeak =
    (minsOfDay >= 12 * 60 + 30 && minsOfDay <= 14 * 60 + 30) ||
    (minsOfDay >= 19 * 60 + 30 && minsOfDay <= 22 * 60);

  const minutesPerKm = isPeak ? 2.6 : 2.1;
  const travelMinutes = Math.max(6, Math.round(roadDistanceKm * minutesPerKm));

  return {
    etaMinutes: prepMinutes + travelMinutes,
    distanceKm: Number(straightKm.toFixed(2)),
    roadDistanceKm,
    travelMinutes,
    trafficCondition: isPeak ? "peak" : "normal",
    isEstimate: true,
  };
}

/**
 * Evaluates whether current Asia/Kolkata (IST) time falls inside "HH:MM-HH:MM" (supports overnight windows like 18:00-02:00).
 */
export function isWithinOpenHours(openHours: string, now = new Date()): boolean {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(openHours.trim());
  if (!match) return true;

  const openMins = Number(match[1]) * 60 + Number(match[2]);
  const closeMins = Number(match[3]) * 60 + Number(match[4]);
  const nowMins = getAsiaKolkataMinutesOfDay(now);

  if (closeMins > openMins) {
    return nowMins >= openMins && nowMins <= closeMins;
  }
  return nowMins >= openMins || nowMins <= closeMins;
}

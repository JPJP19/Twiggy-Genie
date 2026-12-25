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

export function normalizeCity(input?: string | null): CityCenter {
  if (!input) return CITY_CENTERS.Bengaluru;
  const trimmed = input.trim().toLowerCase();
  if (trimmed === "bangalore") return CITY_CENTERS.Bengaluru;
  const found = Object.values(CITY_CENTERS).find(
    (c) => c.city.toLowerCase() === trimmed
  );
  return found ?? CITY_CENTERS.Bengaluru;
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

/**
 * Delivery ETA = dish prep_minutes + distance-based travel time (~2.5 min/km, min 6 min).
 */
export function calculateEtaMinutes(
  prepMinutes: number,
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number
): { etaMinutes: number; distanceKm: number; travelMinutes: number } {
  const distanceKm = Number(
    haversineKm(userLat, userLng, restLat, restLng).toFixed(2)
  );
  const travelMinutes = Math.max(6, Math.round(distanceKm * 2.5));
  return {
    etaMinutes: prepMinutes + travelMinutes,
    distanceKm,
    travelMinutes,
  };
}

import { NextResponse } from "next/server";
import { resolveUserFromRequest } from "@/lib/auth";
import { CommerceError, searchRestaurants } from "@/lib/commerce";

export async function GET(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const url = new URL(req.url);
    const num = (key: string) => {
      const v = url.searchParams.get(key);
      if (v === null || v === "") return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };

    const result = await searchRestaurants(user, {
      query: url.searchParams.get("query") || undefined,
      city: url.searchParams.get("city") || undefined,
      cuisine: url.searchParams.get("cuisine") || undefined,
      veg_only: url.searchParams.get("veg_only") === "true",
      jain_only: url.searchParams.get("jain_only") === "true",
      max_price: num("max_price"),
      price_band: num("price_band"),
      min_rating: num("min_rating"),
      max_eta_minutes: num("max_eta_minutes"),
      spice_level: num("spice_level"),
      max_spice: num("max_spice"),
      open_only: url.searchParams.get("open_only") === "true",
      limit: num("limit"),
    });

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof CommerceError) {
      return NextResponse.json(
        { error: err.code, message: err.message, details: err.details },
        { status: err.status }
      );
    }
    console.error("Search restaurants error:", err);
    return NextResponse.json(
      { error: "Failed to search restaurants." },
      { status: 500 }
    );
  }
}

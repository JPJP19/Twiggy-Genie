import { NextResponse } from "next/server";
import { resolveUserFromRequest } from "@/lib/auth";
import {
  getLiveWeatherSuggestion,
  getTimeOfDaySuggestion,
} from "@/lib/suggestions";

export async function GET(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const timeOfDay = getTimeOfDaySuggestion();
  const weather = await getLiveWeatherSuggestion(user.city, user.lat, user.lng);

  return NextResponse.json({
    time_of_day: timeOfDay,
    weather,
  });
}

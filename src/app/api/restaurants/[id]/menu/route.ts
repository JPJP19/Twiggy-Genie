import { NextResponse } from "next/server";
import { resolveUserFromRequest } from "@/lib/auth";
import { CommerceError, getMenu } from "@/lib/commerce";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { id } = await context.params;
    const url = new URL(req.url);
    const num = (key: string) => {
      const v = url.searchParams.get(key);
      return v !== null && v !== "" ? Number(v) : undefined;
    };

    const result = await getMenu(user, id, {
      query: url.searchParams.get("query") || undefined,
      max_price: num("max_price"),
      max_spice: num("max_spice"),
      min_spice: num("min_spice"),
      include_unsafe: url.searchParams.get("include_unsafe") === "true",
    });

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof CommerceError) {
      return NextResponse.json(
        { error: err.code, message: err.message, details: err.details },
        { status: err.status }
      );
    }
    console.error("Get menu error:", err);
    return NextResponse.json(
      { error: "Failed to load menu." },
      { status: 500 }
    );
  }
}

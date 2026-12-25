import { NextResponse } from "next/server";
import { resolveUserFromRequest } from "@/lib/auth";
import { CommerceError, previewOrder } from "@/lib/commerce";

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const preview = await previewOrder(user);
    return NextResponse.json(preview);
  } catch (err) {
    if (err instanceof CommerceError) {
      return NextResponse.json(
        { error: err.code, message: err.message, details: err.details },
        { status: err.status }
      );
    }
    console.error("Preview order error:", err);
    return NextResponse.json(
      { error: "Failed to preview order." },
      { status: 500 }
    );
  }
}

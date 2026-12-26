import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveUserFromRequest } from "@/lib/auth";
import {
  acknowledgeUnverifiedAllergenRisk,
  CommerceError,
  getAllergenAckPreview,
} from "@/lib/commerce";
import { assertMcpScope } from "@/lib/mcp-server";

const ackSchema = z.object({
  dish_id: z.string().min(1),
  expected_warning: z.string().optional(),
});

export async function GET(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    if (req.headers.get("authorization")) {
      assertMcpScope(user.scopes, "mcp:consent");
    }
    const url = new URL(req.url);
    const dishId = url.searchParams.get("dish_id")?.trim() || "";
    if (!dishId) {
      return NextResponse.json(
        { error: "MISSING_DISH_ID", message: "dish_id query parameter is required." },
        { status: 400 }
      );
    }
    const preview = await getAllergenAckPreview(user, dishId);
    return NextResponse.json(preview, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    if (err instanceof CommerceError) {
      return NextResponse.json(
        { error: err.code, message: err.message, ...(err.details ?? {}) },
        { status: err.status }
      );
    }
    console.error("Allergen ack preview error:", err);
    return NextResponse.json(
      { error: "Failed to load allergen warning details." },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    if (req.headers.get("authorization")) {
      assertMcpScope(user.scopes, "mcp:consent");
    }
    const body = await req.json();
    const parsed = ackSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "INVALID_PAYLOAD", details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const res = await acknowledgeUnverifiedAllergenRisk(
      user,
      parsed.data.dish_id,
      parsed.data.expected_warning
    );
    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof CommerceError) {
      return NextResponse.json(
        { error: err.code, message: err.message, ...(err.details ?? {}) },
        { status: err.status }
      );
    }
    console.error("Allergen ack confirm error:", err);
    return NextResponse.json(
      { error: "Failed to record allergen acknowledgement." },
      { status: 500 }
    );
  }
}

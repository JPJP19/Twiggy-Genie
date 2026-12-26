import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveUserFromRequest } from "@/lib/auth";
import {
  CommerceError,
  getUserPreferenceMemory,
  listUserOrders,
  placeOrder,
  recordOrderQuoteConsent,
} from "@/lib/commerce";

const placeOrderSchema = z.object({
  confirmation_id: z.string().min(1),
  high_value_confirmed: z.boolean().optional(),
});

export async function GET(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const [orders, memory] = await Promise.all([
    listUserOrders(user),
    getUserPreferenceMemory(user.id),
  ]);
  return NextResponse.json(
    { orders, memory },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const parsed = placeOrderSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid order payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const isSessionAuth = !req.headers.get("authorization");
    if (isSessionAuth) {
      await recordOrderQuoteConsent(user.id, parsed.data.confirmation_id);
    }
    const order = await placeOrder(user, {
      ...parsed.data,
      require_user_consent: isSessionAuth,
    });
    return NextResponse.json(order, { status: 201 });
  } catch (err) {
    if (err instanceof CommerceError) {
      return NextResponse.json(
        { error: err.code, message: err.message, details: err.details },
        { status: err.status }
      );
    }
    console.error("Place order error:", err);
    return NextResponse.json(
      { error: "Failed to place order." },
      { status: 500 }
    );
  }
}

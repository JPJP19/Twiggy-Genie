import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { orderPreviews } from "@/db/schema";
import { resolveUserFromRequest } from "@/lib/auth";
import { CommerceError, computeQuoteAllergyWarnings } from "@/lib/commerce";
import { assertMcpScope } from "@/lib/mcp-server";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    if (req.headers.get("authorization")) {
      assertMcpScope(user.scopes, "mcp:consent");
    }

    const { id } = await context.params;
    const db = getDb();
    const [quote] = await db
      .select()
      .from(orderPreviews)
      .where(and(eq(orderPreviews.id, id.trim()), eq(orderPreviews.userId, user.id)))
      .limit(1);

    if (!quote) {
      return NextResponse.json({ error: "Quote not found." }, { status: 404 });
    }

    const safety = await computeQuoteAllergyWarnings(user, quote.itemsSnapshot);

    return NextResponse.json(
      {
        confirmation_id: quote.id,
        restaurant_id: quote.restaurantId,
        restaurant_name: quote.restaurantName,
        items: quote.itemsSnapshot,
        delivery_address: quote.deliveryAddress,
        subtotal_amount: quote.subtotalAmount,
        delivery_fee: quote.deliveryFee,
        platform_fee: quote.platformFee,
        gst_amount: quote.gstAmount,
        discount_amount: quote.discountAmount,
        total_amount: quote.totalAmount,
        eta_minutes: quote.etaMinutes,
        cross_contamination_verified: safety.cross_contamination_verified,
        allergy_warnings: safety.allergy_warnings,
        requires_high_value_confirm: quote.requiresHighValueConfirm,
        user_confirmed_at: quote.userConfirmedAt?.toISOString() ?? null,
        high_value_approved_at: quote.highValueApprovedAt?.toISOString() ?? null,
        used: quote.used,
        expires_at: quote.expiresAt.toISOString(),
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    if (err instanceof CommerceError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.status }
      );
    }
    return NextResponse.json({ error: "Failed to load quote." }, { status: 500 });
  }
}

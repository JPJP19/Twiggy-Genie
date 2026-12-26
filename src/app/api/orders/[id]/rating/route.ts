import crypto from "crypto";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { orderRatings } from "@/db/schema";
import { resolveUserFromRequest } from "@/lib/auth";
import { CommerceError, trackOrder } from "@/lib/commerce";
import { checkRateLimit } from "@/lib/rate-limit";

const ratingSchema = z.object({
  food_rating: z.number().int().min(1).max(5),
  delivery_rating: z.number().int().min(1).max(5),
  review_text: z.string().trim().max(300).optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const rl = await checkRateLimit(`order_rating:${user.id}`, 20, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many rating submissions. Please wait and try again." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = ratingSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Please select 1 to 5 stars for both food quality and delivery." },
        { status: 400 }
      );
    }

    const tracked = await trackOrder(user, id);
    if (tracked.status !== "DELIVERED") {
      return NextResponse.json(
        { error: "You can rate an order once it has been delivered." },
        { status: 409 }
      );
    }

    const db = getDb();
    const [existing] = await db
      .select()
      .from(orderRatings)
      .where(eq(orderRatings.orderId, tracked.order_id))
      .limit(1);

    if (existing) {
      return NextResponse.json(
        { error: "You have already rated this order." },
        { status: 409 }
      );
    }

    const [created] = await db
      .insert(orderRatings)
      .values({
        id: `rat_${crypto.randomUUID()}`,
        orderId: tracked.order_id,
        userId: user.id,
        foodRating: parsed.data.food_rating,
        deliveryRating: parsed.data.delivery_rating,
        reviewText: (parsed.data.review_text ?? "").trim(),
      })
      .returning();

    return NextResponse.json(
      {
        order_id: tracked.order_id,
        rating: {
          food_rating: created.foodRating,
          delivery_rating: created.deliveryRating,
          review_text: created.reviewText,
          created_at: created.createdAt.toISOString(),
        },
      },
      { status: 201, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    if (error instanceof CommerceError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    const code = (error as { code?: string })?.code;
    if (code === "23505") {
      return NextResponse.json(
        { error: "You have already rated this order." },
        { status: 409 }
      );
    }
    console.error("Order rating error:", error);
    return NextResponse.json(
      { error: "Failed to save rating." },
      { status: 500 }
    );
  }
}

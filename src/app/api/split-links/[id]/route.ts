import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { splitLinks } from "@/db/schema";

const payShareSchema = z.object({
  token: z.string().min(1),
  share_id: z.string().min(1),
});

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const url = new URL(req.url);
  const token = url.searchParams.get("token")?.trim() || "";
  const db = getDb();

  const [link] = await db
    .select()
    .from(splitLinks)
    .where(eq(splitLinks.id, id))
    .limit(1);

  if (!link) {
    return NextResponse.json(
      { error: "Payment link not found." },
      { status: 404 }
    );
  }
  if (link.shareToken !== token) {
    return NextResponse.json(
      { error: "Invalid payment link token." },
      { status: 403 }
    );
  }
  if (link.expiresAt.getTime() <= Date.now()) {
    return NextResponse.json(
      { error: "This payment link has expired." },
      { status: 410 }
    );
  }

  return NextResponse.json({
    id: link.id,
    creator_name: link.creatorName,
    order_id: link.orderId,
    restaurant_name: link.restaurantName,
    items_summary: link.itemsSummary,
    total_amount: link.totalAmount,
    shares: link.shares,
    expires_at: link.expiresAt.toISOString(),
  });
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const db = getDb();

  try {
    const body = await req.json();
    const parsed = payShareSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid payment payload." },
        { status: 400 }
      );
    }

    const updated = await db.transaction(async (tx) => {
      const [link] = await tx
        .select()
        .from(splitLinks)
        .where(eq(splitLinks.id, id))
        .for("update")
        .limit(1);

      if (!link) {
        return { error: "Payment link not found.", status: 404 as const };
      }
      if (link.shareToken !== parsed.data.token) {
        return { error: "Invalid payment link token.", status: 403 as const };
      }
      if (link.expiresAt.getTime() <= Date.now()) {
        return { error: "This payment link has expired.", status: 410 as const };
      }

      const target = link.shares.find((s) => s.id === parsed.data.share_id);
      if (!target) {
        return { error: "Share not found.", status: 404 as const };
      }
      if (target.paid) {
        return { error: "This share is already paid.", status: 409 as const };
      }

      const nextShares = link.shares.map((s) =>
        s.id === target.id
          ? { ...s, paid: true, paidAt: new Date().toISOString() }
          : s
      );

      await tx
        .update(splitLinks)
        .set({ shares: nextShares })
        .where(eq(splitLinks.id, link.id));

      return { shares: nextShares, status: 200 as const };
    });

    if ("error" in updated) {
      return NextResponse.json(
        { error: updated.error },
        { status: updated.status }
      );
    }

    return NextResponse.json({ shares: updated.shares });
  } catch (error) {
    console.error("Pay split share error:", error);
    return NextResponse.json(
      { error: "Failed to process payment." },
      { status: 500 }
    );
  }
}

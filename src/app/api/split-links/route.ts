import crypto from "crypto";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import {
  orderItems,
  orders,
  splitLinks,
  type SplitShareItem,
} from "@/db/schema";
import { resolveUserFromRequest } from "@/lib/auth";

const createSplitSchema = z.object({
  order_id: z.string().min(1),
  friends: z
    .array(
      z.object({
        name: z.string().min(1).max(60),
        amount: z.number().int().positive().optional(),
      })
    )
    .min(1)
    .max(15),
  include_host: z.boolean().default(true),
});

export async function GET(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(splitLinks)
    .where(eq(splitLinks.creatorUserId, user.id));

  return NextResponse.json({
    split_links: rows.map((row) => ({
      id: row.id,
      order_id: row.orderId,
      share_path: `/split/${row.id}?token=${row.shareToken}`,
      total_amount: row.totalAmount,
      shares: row.shares,
      expires_at: row.expiresAt.toISOString(),
    })),
  });
}

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json();
    const parsed = createSplitSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid split payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const db = getDb();
    const [order] = await db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.id, parsed.data.order_id.trim()),
          eq(orders.userId, user.id)
        )
      )
      .limit(1);

    if (!order) {
      return NextResponse.json({ error: "Order not found." }, { status: 404 });
    }
    if (order.status === "CANCELLED") {
      return NextResponse.json(
        { error: "Cancelled orders cannot be split." },
        { status: 400 }
      );
    }

    const [existing] = await db
      .select()
      .from(splitLinks)
      .where(eq(splitLinks.orderId, order.id))
      .limit(1);

    if (existing) {
      return NextResponse.json(
        {
          error:
            "A split payment link already exists for this order. Share the existing link instead of creating another.",
          existing_share_path: `/split/${existing.id}?token=${existing.shareToken}`,
          split_link: existing,
        },
        { status: 409 }
      );
    }

    const items = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));

    if (
      parsed.data.friends.some((f) =>
        /\(host\)$/i.test(f.name.trim())
      )
    ) {
      return NextResponse.json(
        { error: "Friend names cannot end with '(Host)'." },
        { status: 400 }
      );
    }

    const participants = [
      ...(parsed.data.include_host
        ? [{ name: `${user.name} (Host)`, amount: undefined, isHost: true }]
        : []),
      ...parsed.data.friends.map((f) => ({
        name: f.name.trim(),
        amount: f.amount,
        isHost: false,
      })),
    ];

    const hasCustomAmounts = parsed.data.friends.some(
      (f) => typeof f.amount === "number"
    );

    let shares: SplitShareItem[] = [];
    if (hasCustomAmounts) {
      if (parsed.data.friends.some((f) => typeof f.amount !== "number")) {
        return NextResponse.json(
          {
            error:
              "Enter an amount for every friend when using custom shares, or leave all blank for an equal split.",
          },
          { status: 400 }
        );
      }
      const friendsSum = parsed.data.friends.reduce(
        (sum, f) => sum + (f.amount ?? 0),
        0
      );
      if (friendsSum > order.totalAmount) {
        return NextResponse.json(
          {
            error: `Friend amounts (₹${friendsSum}) exceed order total (₹${order.totalAmount}).`,
          },
          { status: 400 }
        );
      }
      if (!parsed.data.include_host && friendsSum !== order.totalAmount) {
        return NextResponse.json(
          {
            error: `When excluding host share, friend amounts (₹${friendsSum}) must equal the full order total (₹${order.totalAmount}).`,
          },
          { status: 400 }
        );
      }
      const hostShare = order.totalAmount - friendsSum;
      shares = participants.map((p) => {
        const amt = p.isHost ? hostShare : p.amount ?? 0;
        return {
          id: `shr_${crypto.randomBytes(6).toString("hex")}`,
          name: p.name,
          amount: amt,
          paid: p.isHost,
          paidAt: p.isHost ? new Date().toISOString() : null,
          isHost: p.isHost,
        };
      });
    } else {
      const n = participants.length;
      const base = Math.floor(order.totalAmount / n);
      let rem = order.totalAmount - base * n;
      shares = participants.map((p) => {
        const extra = rem > 0 ? 1 : 0;
        if (rem > 0) rem--;
        return {
          id: `shr_${crypto.randomBytes(6).toString("hex")}`,
          name: p.name,
          amount: base + extra,
          paid: p.isHost,
          paidAt: p.isHost ? new Date().toISOString() : null,
          isHost: p.isHost,
        };
      });
    }

    const allocatedSum = shares.reduce((sum, s) => sum + s.amount, 0);
    if (
      allocatedSum !== order.totalAmount ||
      shares.some((s) => !Number.isInteger(s.amount) || s.amount < 0)
    ) {
      return NextResponse.json(
        { error: "Split shares failed exact order total validation." },
        { status: 400 }
      );
    }

    const id = `spl_${crypto.randomBytes(10).toString("hex")}`;
    const shareToken = crypto.randomBytes(16).toString("hex");
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const [created] = await db
      .insert(splitLinks)
      .values({
        id,
        creatorUserId: user.id,
        creatorName: user.name,
        orderId: order.id,
        restaurantName: order.restaurantName,
        itemsSummary: items.map((i) => ({
          name: i.dishName,
          quantity: i.quantity,
          unit_price: i.unitPrice,
        })),
        totalAmount: order.totalAmount,
        shares,
        shareToken,
        expiresAt,
      })
      .returning();

    return NextResponse.json({
      split_link: created,
      share_path: `/split/${id}?token=${shareToken}`,
    });
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === "23505") {
      return NextResponse.json(
        {
          error:
            "A split payment link already exists for this order. Share the existing link instead.",
        },
        { status: 409 }
      );
    }
    console.error("Create split link error:", error);
    return NextResponse.json(
      { error: "Failed to create payment split link." },
      { status: 500 }
    );
  }
}

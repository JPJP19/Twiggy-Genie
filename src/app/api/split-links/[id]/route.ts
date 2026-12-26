import crypto from "crypto";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { orders, splitLinks, type SplitShareItem } from "@/db/schema";
import { resolveUserFromRequest, safeTokenEqual } from "@/lib/auth";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const payShareSchema = z
  .object({
    token: z.string().min(1),
    share_id: z.string().min(1),
    expected_amount: z.number().int().positive(),
  })
  .strict();

const addFriendsSchema = z.object({
  friends: z
    .array(
      z.object({
        name: z.string().min(1).max(60),
        amount: z.number().int().positive().optional(),
      })
    )
    .min(1)
    .max(15),
});

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`split_get:${ip}`, 60, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait briefly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }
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
  if (!safeTokenEqual(token, link.shareToken)) {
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

  return NextResponse.json(
    {
      id: link.id,
      creator_name: link.creatorName,
      order_id: link.orderId,
      restaurant_name: link.restaurantName,
      items_summary: link.itemsSummary,
      total_amount: link.totalAmount,
      shares: link.shares,
      expires_at: link.expiresAt.toISOString(),
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`split_pay:${ip}`, 30, 5 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many payment attempts. Please wait briefly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }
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
      if (!safeTokenEqual(parsed.data.token, link.shareToken)) {
        return { error: "Invalid payment link token.", status: 403 as const };
      }
      if (link.expiresAt.getTime() <= Date.now()) {
        return { error: "This payment link has expired.", status: 410 as const };
      }

      const [orderRow] = await tx
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, link.orderId))
        .limit(1);
      if (orderRow?.status === "CANCELLED") {
        return {
          error: "This order was cancelled; split payment is closed.",
          status: 409 as const,
        };
      }

      const target = link.shares.find((s) => s.id === parsed.data.share_id);
      if (!target) {
        return { error: "Share not found.", status: 404 as const };
      }
      if (target.isHost) {
        return { error: "Host share cannot be paid via friend link.", status: 400 as const };
      }
      if (target.amount !== parsed.data.expected_amount) {
        return {
          error: `Requested amount ₹${parsed.data.expected_amount} does not match share total ₹${target.amount}.`,
          status: 400 as const,
        };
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

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const db = getDb();

  try {
    const body = await req.json();
    const parsed = addFriendsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid friend payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    if (
      parsed.data.friends.some((f) => /\(host\)$/i.test(f.name.trim()))
    ) {
      return NextResponse.json(
        { error: "Friend names cannot end with '(Host)'." },
        { status: 400 }
      );
    }

    const result = await db.transaction(async (tx) => {
      const [link] = await tx
        .select()
        .from(splitLinks)
        .where(eq(splitLinks.id, id))
        .for("update")
        .limit(1);

      if (!link) {
        return { error: "Payment link not found.", status: 404 as const };
      }
      if (link.creatorUserId !== user.id) {
        return { error: "Forbidden", status: 403 as const };
      }
      if (link.expiresAt.getTime() <= Date.now()) {
        return { error: "This payment link has expired.", status: 410 as const };
      }

      const hostShare = link.shares.find(
        (s) => s.isHost === true || (s.isHost === undefined && s.name.endsWith("(Host)"))
      );
      const existingFriends = link.shares.filter(
        (s) => s !== hostShare
      );

      if (existingFriends.length + parsed.data.friends.length > 15) {
        return {
          error: "Maximum 15 friends allowed on a single split link.",
          status: 400 as const,
        };
      }

      const newNames = parsed.data.friends.map((f) => ({
        name: f.name.trim(),
        amount: f.amount,
      }));
      const anyPaidFriend = existingFriends.some((s) => s.paid);
      const hasCustom = newNames.some((f) => typeof f.amount === "number");

      if (hasCustom && newNames.some((f) => typeof f.amount !== "number")) {
        return {
          error:
            "Enter an amount for every added friend, or leave blank for an equal split.",
          status: 400 as const,
        };
      }

      let nextShares: SplitShareItem[];

      if (!anyPaidFriend && !hasCustom) {
        // Re-split entire order equally across host + all friends
        const allParticipants = [
          ...(hostShare ? [{ name: hostShare.name, isHost: true }] : []),
          ...existingFriends.map((f) => ({ name: f.name, isHost: false })),
          ...newNames.map((f) => ({ name: f.name, isHost: false })),
        ];
        const n = allParticipants.length;
        const base = Math.floor(link.totalAmount / n);
        let rem = link.totalAmount - base * n;
        nextShares = allParticipants.map((p) => {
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
      } else {
        // Keep existing friend shares untouched; allocate new shares strictly from host's share
        const availableFromHost = hostShare ? hostShare.amount : 0;
        if (availableFromHost <= 0) {
          return {
            error: `The full order total (₹${link.totalAmount}) is already allocated to existing friends.`,
            status: 400 as const,
          };
        }

        let newFriendShares: SplitShareItem[];
        let updatedHostAmount: number;

        if (hasCustom) {
          const requestedSum = newNames.reduce(
            (sum, f) => sum + (f.amount ?? 0),
            0
          );
          if (requestedSum > availableFromHost) {
            return {
              error: `Added amounts (₹${requestedSum}) exceed your remaining host share (₹${availableFromHost}).`,
              status: 400 as const,
            };
          }
          updatedHostAmount = availableFromHost - requestedSum;
          newFriendShares = newNames.map((f) => ({
            id: `shr_${crypto.randomBytes(6).toString("hex")}`,
            name: f.name,
            amount: f.amount ?? 0,
            paid: false,
            paidAt: null,
            isHost: false,
          }));
        } else {
          const splitCount = newNames.length + 1; // host + newly added friends
          const base = Math.floor(availableFromHost / splitCount);
          let rem = availableFromHost - base * splitCount;
          const hostExtra = rem > 0 ? 1 : 0;
          if (rem > 0) rem--;
          updatedHostAmount = base + hostExtra;
          newFriendShares = newNames.map((f) => {
            const extra = rem > 0 ? 1 : 0;
            if (rem > 0) rem--;
            return {
              id: `shr_${crypto.randomBytes(6).toString("hex")}`,
              name: f.name,
              amount: base + extra,
              paid: false,
              paidAt: null,
              isHost: false,
            };
          });
        }

        nextShares = [
          ...(hostShare ? [{ ...hostShare, amount: updatedHostAmount, isHost: true }] : []),
          ...existingFriends,
          ...newFriendShares,
        ];
      }

      const allocatedSum = nextShares.reduce((sum, s) => sum + s.amount, 0);
      if (
        allocatedSum !== link.totalAmount ||
        nextShares.some((s) => !Number.isInteger(s.amount) || s.amount < 0)
      ) {
        return {
          error: "Split shares failed exact order total validation.",
          status: 400 as const,
        };
      }

      await tx
        .update(splitLinks)
        .set({ shares: nextShares })
        .where(eq(splitLinks.id, link.id));

      return {
        shares: nextShares,
        share_path: `/split/${link.id}?token=${link.shareToken}`,
        status: 200 as const,
      };
    });

    if ("error" in result) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status }
      );
    }

    return NextResponse.json({
      shares: result.shares,
      share_path: result.share_path,
    });
  } catch (error) {
    console.error("Update split link error:", error);
    return NextResponse.json(
      { error: "Failed to update payment split link." },
      { status: 500 }
    );
  }
}

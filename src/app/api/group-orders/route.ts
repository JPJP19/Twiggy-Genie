import crypto from "crypto";
import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { groupOrders } from "@/db/schema";
import { resolveUserFromRequest } from "@/lib/auth";

const createGroupSchema = z.object({
  restaurant_id: z.string().optional(),
});

export async function GET(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const db = getDb();
  const rows = await db
    .select()
    .from(groupOrders)
    .where(eq(groupOrders.hostUserId, user.id))
    .orderBy(desc(groupOrders.createdAt))
    .limit(5);
  return NextResponse.json({ group_orders: rows });
}

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const parsed = createGroupSchema.safeParse(body);
    const id = `grp_${crypto.randomBytes(4).toString("hex")}`;
    const db = getDb();

    const [created] = await db
      .insert(groupOrders)
      .values({
        id,
        hostUserId: user.id,
        hostName: user.name,
        city: user.city,
        restaurantId: parsed.success ? parsed.data.restaurant_id ?? null : null,
        status: "OPEN",
      })
      .returning();

    return NextResponse.json({
      group_order: created,
      share_path: `/group/${id}`,
    });
  } catch (error) {
    console.error("Create group order error:", error);
    return NextResponse.json(
      { error: "Failed to create group order." },
      { status: 500 }
    );
  }
}

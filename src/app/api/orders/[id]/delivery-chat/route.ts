import crypto from "crypto";
import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { deliveryMessages } from "@/db/schema";
import { resolveUserFromRequest } from "@/lib/auth";
import { CommerceError, trackOrder } from "@/lib/commerce";
import { formatMaskedPhone } from "@/lib/email-otp";
import { checkRateLimit } from "@/lib/rate-limit";

const PARTNER_NAME = "Arjun (Simulated Partner)";

const postMessageSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Enter a message or delivery instruction.")
    .max(300, "Message must be 300 characters or fewer."),
});

function buildSimulatedPartnerReply(
  customerMessage: string,
  tracked: Awaited<ReturnType<typeof trackOrder>>,
  maskedPhone: string | null,
  phoneVerified: boolean
): string {
  const lower = customerMessage.toLowerCase();
  const phoneNote = phoneVerified && maskedPhone
    ? `I have your verified number (${maskedPhone}) ready if needed.`
    : "Please add & verify your mobile number in Profile if you'd like courier callback details on file.";

  if (/\b(call|phone|ring|reach|contact|number)\b/.test(lower)) {
    return `Noted — I will call on ${maskedPhone ?? "your registered number"} upon reaching ${tracked.delivery_address}. ${phoneNote}`;
  }
  if (/\b(gate|guard|security|code|intercom|apartment|flat|floor|lift|building|block)\b/.test(lower)) {
    return `Got the access instructions for ${tracked.delivery_address}. I'll follow these directions when I arrive (est. ~${tracked.eta_minutes} min).`;
  }
  if (/\b(leave|door|outside|bag|contactless|reception|desk)\b/.test(lower)) {
    return `Understood! I'll leave your ${tracked.restaurant_name} order safely as requested at ${tracked.delivery_address} and update the status right away.`;
  }
  if (/\b(where|eta|time|late|fast|hurry|soon|status|long)\b/.test(lower)) {
    return tracked.status === "OUT_FOR_DELIVERY"
      ? `Your order is currently out for delivery (simulated timeline) with roughly ~${tracked.eta_minutes} min estimated to ${tracked.delivery_address}.`
      : `Your order from ${tracked.restaurant_name} is at "${tracked.status.toLowerCase().replace(/_/g, " ")}" stage — estimated delivery ~${tracked.eta_minutes} min.`;
  }
  if (/\b(thank|thanks|ok|okay|cool|great|sure)\b/.test(lower)) {
    return `You're welcome! Looking forward to handing over your ${tracked.restaurant_name} order shortly.`;
  }
  return `Copy that — noted for your ${tracked.restaurant_name} delivery to ${tracked.delivery_address}. ${phoneNote}`;
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const rl = await checkRateLimit(`delivery_chat_get:${user.id}`, 60, 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many chat refresh requests. Please wait briefly." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const { id } = await context.params;
    const tracked = await trackOrder(user, id);
    const db = getDb();

    let rows = await db
      .select()
      .from(deliveryMessages)
      .where(eq(deliveryMessages.orderId, tracked.order_id))
      .orderBy(asc(deliveryMessages.createdAt));

    const maskedPhone = formatMaskedPhone(user.phone);

    if (rows.length === 0 && tracked.status !== "CANCELLED") {
      const greeting =
        tracked.status === "DELIVERED"
          ? `Your order ${tracked.order_id} from ${tracked.restaurant_name} has been delivered to ${tracked.delivery_address}.`
          : `Hi ${user.name}, I'm ${PARTNER_NAME} handling order ${tracked.order_id} from ${tracked.restaurant_name}. ${
              user.phoneVerified && maskedPhone
                ? `Your verified contact (${maskedPhone}) is on file.`
                : "Verify your mobile number in Profile so delivery calls stay on file."
            } Share gate codes or delivery instructions anytime.`;

      const [seeded] = await db
        .insert(deliveryMessages)
        .values({
          id: `dmsg_${crypto.randomUUID()}`,
          orderId: tracked.order_id,
          userId: user.id,
          senderRole: "partner",
          senderName: PARTNER_NAME,
          message: greeting,
        })
        .returning();
      if (seeded) {
        rows = [seeded];
      }
    }

    return NextResponse.json(
      {
        order_id: tracked.order_id,
        status: tracked.status,
        partner_name: PARTNER_NAME,
        simulated: true,
        contact_phone: maskedPhone,
        phone_verified: user.phoneVerified,
        messages: rows.map((m) => ({
          id: m.id,
          sender_role: m.senderRole,
          sender_name: m.senderName,
          message: m.message,
          created_at: m.createdAt.toISOString(),
        })),
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    if (error instanceof CommerceError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error("Delivery chat GET error:", error);
    return NextResponse.json(
      { error: "Failed to load delivery chat." },
      { status: 500 }
    );
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const rl = await checkRateLimit(`delivery_chat_post:${user.id}`, 25, 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many messages sent. Please wait a moment." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = postMessageSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors.message?.[0] || "Invalid message." },
        { status: 400 }
      );
    }

    const tracked = await trackOrder(user, id);
    if (tracked.status === "DELIVERED" || tracked.status === "CANCELLED") {
      return NextResponse.json(
        { error: `Delivery chat is closed because this order is ${tracked.status.toLowerCase()}.` },
        { status: 409 }
      );
    }

    const db = getDb();
    const maskedPhone = formatMaskedPhone(user.phone);
    const customerMsg = parsed.data.message;
    const partnerReply = buildSimulatedPartnerReply(
      customerMsg,
      tracked,
      maskedPhone,
      user.phoneVerified
    );

    const now = Date.now();
    await db.insert(deliveryMessages).values([
      {
        id: `dmsg_${crypto.randomUUID()}`,
        orderId: tracked.order_id,
        userId: user.id,
        senderRole: "customer",
        senderName: user.name,
        message: customerMsg,
        createdAt: new Date(now),
      },
      {
        id: `dmsg_${crypto.randomUUID()}`,
        orderId: tracked.order_id,
        userId: user.id,
        senderRole: "partner",
        senderName: PARTNER_NAME,
        message: partnerReply,
        createdAt: new Date(now + 200),
      },
    ]);

    const rows = await db
      .select()
      .from(deliveryMessages)
      .where(eq(deliveryMessages.orderId, tracked.order_id))
      .orderBy(asc(deliveryMessages.createdAt));

    return NextResponse.json(
      {
        order_id: tracked.order_id,
        status: tracked.status,
        partner_name: PARTNER_NAME,
        simulated: true,
        contact_phone: maskedPhone,
        phone_verified: user.phoneVerified,
        messages: rows.map((m) => ({
          id: m.id,
          sender_role: m.senderRole,
          sender_name: m.senderName,
          message: m.message,
          created_at: m.createdAt.toISOString(),
        })),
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
    console.error("Delivery chat POST error:", error);
    return NextResponse.json(
      { error: "Failed to send delivery instruction." },
      { status: 500 }
    );
  }
}

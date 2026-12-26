import crypto from "crypto";
import { NextResponse } from "next/server";
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { authOtpChallenges, users } from "@/db/schema";
import { resolveUserFromRequest, toSafeUser } from "@/lib/auth";
import {
  normalizeAndValidatePhone,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
  sendNeonEmailOtp,
  verifyNeonEmailOtp,
} from "@/lib/email-otp";
import { checkRateLimit } from "@/lib/rate-limit";

const requestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("send"),
    phone: z.string().trim().min(8).max(24),
  }),
  z.object({
    action: z.literal("verify"),
    challenge_id: z.string().min(1),
    otp: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit verification code."),
  }),
]);

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!user.email) {
    return NextResponse.json(
      { error: "A verified account email is required to confirm your phone number." },
      { status: 400 }
    );
  }

  try {
    const body = await req.json();
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid phone verification request." },
        { status: 400 }
      );
    }

    const db = getDb();

    if (parsed.data.action === "send") {
      const rl = await checkRateLimit(`phone_otp_send:${user.id}`, 5, 10 * 60 * 1000);
      if (!rl.allowed) {
        return NextResponse.json(
          { error: "Too many verification codes requested. Please wait a few minutes." },
          { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
        );
      }

      const phone = normalizeAndValidatePhone(parsed.data.phone);
      if (!phone) {
        return NextResponse.json(
          {
            error:
              "Please enter a valid 10-digit Indian mobile number or international number with country code (e.g. +91 9876543210).",
          },
          { status: 400 }
        );
      }

      const [taken] = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.phone, phone), ne(users.id, user.id)))
        .limit(1);
      if (taken) {
        return NextResponse.json(
          { error: "This mobile number is already registered to another account." },
          { status: 409 }
        );
      }

      const challengeId = `otp_${crypto.randomUUID()}`;
      const expiresAt = new Date(Date.now() + OTP_TTL_MS);

      await db.insert(authOtpChallenges).values({
        id: challengeId,
        purpose: "login",
        email: user.email,
        userId: user.id,
        pendingSignup: {
          passwordHash: "",
          name: user.name,
          city: user.city,
          address: user.address,
          lat: user.lat,
          lng: user.lng,
          diet: user.diet,
          allergens: user.allergens,
          budget: user.budget,
          phone,
        },
        attempts: 0,
        expiresAt,
      });

      const sent = await sendNeonEmailOtp(user.email, req);
      if (!sent.ok) {
        await db
          .delete(authOtpChallenges)
          .where(eq(authOtpChallenges.id, challengeId));
        return NextResponse.json(
          { error: sent.error || "Could not send verification code." },
          { status: 502 }
        );
      }

      return NextResponse.json({
        challenge_id: challengeId,
        email: user.email,
        phone,
        expires_in_seconds: Math.round(OTP_TTL_MS / 1000),
        message: `Enter the 6-digit code sent to ${user.email} to confirm ${phone} for delivery calls.`,
      });
    }

    const verifyRl = await checkRateLimit(`phone_otp_verify:${user.id}`, 10, 10 * 60 * 1000);
    if (!verifyRl.allowed) {
      return NextResponse.json(
        { error: "Too many OTP verification attempts. Please wait and try again." },
        { status: 429, headers: { "Retry-After": String(verifyRl.retryAfterSeconds) } }
      );
    }

    const { challenge_id: challengeId, otp } = parsed.data;
    const [challenge] = await db
      .select()
      .from(authOtpChallenges)
      .where(
        and(
          eq(authOtpChallenges.id, challengeId),
          eq(authOtpChallenges.userId, user.id)
        )
      )
      .limit(1);

    if (!challenge || challenge.usedAt || !challenge.pendingSignup?.phone) {
      return NextResponse.json(
        { error: "Verification session not found or already used." },
        { status: 400 }
      );
    }

    if (challenge.expiresAt.getTime() <= Date.now()) {
      return NextResponse.json(
        { error: "Verification code expired. Please request a new code." },
        { status: 400 }
      );
    }

    if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
      return NextResponse.json(
        { error: "Too many incorrect codes entered. Please request a new code." },
        { status: 429 }
      );
    }

    const check = await verifyNeonEmailOtp(challenge.email, otp, req);
    if (!check.ok) {
      const [updated] = await db
        .update(authOtpChallenges)
        .set({ attempts: sql`${authOtpChallenges.attempts} + 1` })
        .where(eq(authOtpChallenges.id, challengeId))
        .returning({ attempts: authOtpChallenges.attempts });
      const remaining = Math.max(
        OTP_MAX_ATTEMPTS - (updated?.attempts ?? challenge.attempts + 1),
        0
      );
      return NextResponse.json(
        {
          error:
            remaining > 0
              ? `Invalid code. ${remaining} attempt(s) remaining.`
              : "Too many incorrect codes entered.",
        },
        { status: remaining > 0 ? 401 : 429 }
      );
    }

    const confirmedPhone = challenge.pendingSignup.phone;
    const updatedUser = await db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(authOtpChallenges)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(authOtpChallenges.id, challengeId),
            isNull(authOtpChallenges.usedAt),
            gt(authOtpChallenges.expiresAt, new Date())
          )
        )
        .returning();

      if (!claimed) return null;

      const [saved] = await tx
        .update(users)
        .set({
          phone: confirmedPhone,
          phoneVerified: true,
        })
        .where(eq(users.id, user.id))
        .returning();
      return saved ?? null;
    });

    if (!updatedUser) {
      return NextResponse.json(
        { error: "Verification session already used or expired." },
        { status: 400 }
      );
    }

    return NextResponse.json({ user: toSafeUser(updatedUser) });
  } catch (error) {
    console.error("Phone verification error:", error);
    return NextResponse.json(
      { error: "Failed to verify phone number." },
      { status: 500 }
    );
  }
}

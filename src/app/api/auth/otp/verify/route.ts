import crypto from "crypto";
import { NextResponse } from "next/server";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { authOtpChallenges, userAddresses, users } from "@/db/schema";
import { setSessionCookie, toSafeUser } from "@/lib/auth";
import { OTP_MAX_ATTEMPTS, verifyNeonEmailOtp } from "@/lib/email-otp";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const verifySchema = z.object({
  challenge_id: z.string().min(1),
  otp: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit verification code."),
});

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`otp_verify:${ip}`, 15, 10 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many OTP verification attempts. Please wait and try again." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const body = await req.json();
    const parsed = verifySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Please enter a valid 6-digit verification code." },
        { status: 400 }
      );
    }

    const { challenge_id: challengeId, otp } = parsed.data;
    const db = getDb();
    const now = new Date();

    const [challenge] = await db
      .select()
      .from(authOtpChallenges)
      .where(eq(authOtpChallenges.id, challengeId))
      .limit(1);

    if (!challenge || challenge.usedAt) {
      return NextResponse.json(
        { error: "Verification session not found or already used. Please sign in again." },
        { status: 400 }
      );
    }

    if (challenge.expiresAt.getTime() <= now.getTime()) {
      return NextResponse.json(
        { error: "Verification code expired. Click Resend code to get a new one." },
        { status: 400 }
      );
    }

    if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
      return NextResponse.json(
        { error: "Too many incorrect codes entered. Please start sign-in again." },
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
      const attemptsUsed = updated?.attempts ?? challenge.attempts + 1;
      const remaining = Math.max(OTP_MAX_ATTEMPTS - attemptsUsed, 0);
      return NextResponse.json(
        {
          error:
            remaining > 0
              ? `Invalid verification code. ${remaining} attempt(s) remaining.`
              : "Too many incorrect codes entered. Please start sign-in again.",
        },
        { status: remaining > 0 ? 401 : 429 }
      );
    }

    const result = await db.transaction(async (tx) => {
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

      if (!claimed) {
        return { error: "Verification session already used or expired.", status: 400 as const };
      }

      if (claimed.purpose === "login") {
        if (!claimed.userId) {
          return { error: "User account not found.", status: 404 as const };
        }
        const [updatedUser] = await tx
          .update(users)
          .set({
            emailVerified: true,
          })
          .where(eq(users.id, claimed.userId))
          .returning();
        if (!updatedUser) {
          return { error: "User account not found.", status: 404 as const };
        }
        return { user: updatedUser, status: 200 as const };
      }

      const pending = claimed.pendingSignup;
      if (!pending) {
        return { error: "Pending signup details missing.", status: 400 as const };
      }

      const [existing] = await tx
        .select({ id: users.id, email: users.email, phone: users.phone })
        .from(users)
        .where(
          pending.phone
            ? or(eq(users.email, claimed.email), eq(users.phone, pending.phone))
            : eq(users.email, claimed.email)
        )
        .limit(1);
      if (existing) {
        return {
          error:
            existing.phone && pending.phone && existing.phone === pending.phone
              ? "An account with this mobile number already exists."
              : "An account with this email already exists.",
          status: 409 as const,
        };
      }

      const userId = `usr_${crypto.randomUUID()}`;
      const [created] = await tx
        .insert(users)
        .values({
          id: userId,
          email: claimed.email,
          passwordHash: pending.passwordHash,
          name: pending.name,
          city: pending.city,
          address: pending.address,
          lat: pending.lat,
          lng: pending.lng,
          diet: pending.diet,
          allergens: pending.allergens,
          budget: pending.budget,
          phone: pending.phone ?? null,
          phoneVerified: Boolean(pending.phone),
          emailVerified: true,
          isEval: false,
        })
        .returning();

      await tx.insert(userAddresses).values({
        id: `addr_${crypto.randomUUID()}`,
        userId: created.id,
        label: "Home",
        city: pending.city,
        address: pending.address,
        lat: pending.lat,
        lng: pending.lng,
        isDefault: true,
      });

      return { user: created, status: 201 as const };
    });

    if ("error" in result) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status }
      );
    }

    await setSessionCookie(result.user.id);
    return NextResponse.json(
      { user: toSafeUser(result.user) },
      { status: result.status }
    );
  } catch (error) {
    console.error("OTP verify error:", error);
    return NextResponse.json(
      { error: "Failed to verify OTP." },
      { status: 500 }
    );
  }
}

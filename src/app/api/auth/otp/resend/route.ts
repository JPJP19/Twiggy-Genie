import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { authOtpChallenges } from "@/db/schema";
import {
  maskEmail,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
  sendNeonEmailOtp,
} from "@/lib/email-otp";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const resendSchema = z.object({
  challenge_id: z.string().min(1),
});

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`otp_resend:${ip}`, 8, 10 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many resend requests. Please wait a few minutes." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const body = await req.json();
    const parsed = resendSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid verification session." },
        { status: 400 }
      );
    }

    const db = getDb();
    const [challenge] = await db
      .select()
      .from(authOtpChallenges)
      .where(eq(authOtpChallenges.id, parsed.data.challenge_id))
      .limit(1);

    if (!challenge || challenge.usedAt) {
      return NextResponse.json(
        { error: "Verification session not found or already completed." },
        { status: 400 }
      );
    }

    if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
      return NextResponse.json(
        { error: "Too many failed attempts. Please sign in again." },
        { status: 429 }
      );
    }

    const emailRl = await checkRateLimit(
      `otp_send:${challenge.email}`,
      5,
      10 * 60 * 1000
    );
    if (!emailRl.allowed) {
      return NextResponse.json(
        { error: "Please wait before requesting another verification code." },
        {
          status: 429,
          headers: { "Retry-After": String(emailRl.retryAfterSeconds) },
        }
      );
    }

    const sent = await sendNeonEmailOtp(challenge.email, req);
    if (!sent.ok) {
      return NextResponse.json(
        { error: sent.error || "Failed to resend verification code." },
        { status: 502 }
      );
    }

    await db
      .update(authOtpChallenges)
      .set({ expiresAt: new Date(Date.now() + OTP_TTL_MS) })
      .where(eq(authOtpChallenges.id, challenge.id));

    return NextResponse.json({
      ok: true,
      message: `A new 6-digit verification code was sent to ${
        challenge.purpose === "login" ? maskEmail(challenge.email) : challenge.email
      }.`,
    });
  } catch (error) {
    console.error("OTP resend error:", error);
    return NextResponse.json(
      { error: "Failed to resend OTP." },
      { status: 500 }
    );
  }
}

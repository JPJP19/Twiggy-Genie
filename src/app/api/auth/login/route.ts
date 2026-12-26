import crypto from "crypto";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { authOtpChallenges, users } from "@/db/schema";
import { setSessionCookie, toSafeUser, verifyPassword } from "@/lib/auth";
import {
  normalizeAndValidateEmail,
  OTP_TTL_MS,
  sendNeonEmailOtp,
} from "@/lib/email-otp";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const loginSchema = z.object({
  email: z.string().min(3).max(254),
  password: z.string().min(1),
});

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`login:${ip}`, 20, 10 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many login attempts. Please wait and try again." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const body = await req.json();
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid email or password format." },
        { status: 400 }
      );
    }

    const email = normalizeAndValidateEmail(parsed.data.email);
    if (!email) {
      return NextResponse.json(
        { error: "Please enter a valid email address." },
        { status: 400 }
      );
    }

    const db = getDb();
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (
      !user ||
      !user.passwordHash ||
      !verifyPassword(parsed.data.password, user.passwordHash)
    ) {
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    // Built-in showcase demo account uses a synthetic address without a real inbox.
    if (email === "demo@twiggy.in") {
      await setSessionCookie(user.id);
      return NextResponse.json({ user: toSafeUser(user) });
    }

    const otpRl = await checkRateLimit(`otp_send:${email}`, 5, 10 * 60 * 1000);
    if (!otpRl.allowed) {
      return NextResponse.json(
        { error: "Too many verification codes requested. Please wait a few minutes." },
        {
          status: 429,
          headers: { "Retry-After": String(otpRl.retryAfterSeconds) },
        }
      );
    }

    const challengeId = `otp_${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);

    await db.insert(authOtpChallenges).values({
      id: challengeId,
      purpose: "login",
      email,
      userId: user.id,
      pendingSignup: null,
      attempts: 0,
      expiresAt,
    });

    const sent = await sendNeonEmailOtp(email, req);
    if (!sent.ok) {
      await db
        .delete(authOtpChallenges)
        .where(eq(authOtpChallenges.id, challengeId));
      return NextResponse.json(
        { error: sent.error || "Failed to send email verification code." },
        { status: 502 }
      );
    }

    return NextResponse.json({
      otp_required: true,
      challenge_id: challengeId,
      email,
      expires_in_seconds: Math.round(OTP_TTL_MS / 1000),
      message: `We sent a 6-digit verification code to ${email}.`,
    });
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { error: "Failed to sign in." },
      { status: 500 }
    );
  }
}

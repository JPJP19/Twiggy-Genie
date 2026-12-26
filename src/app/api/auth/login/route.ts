import crypto from "crypto";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { authOtpChallenges, users } from "@/db/schema";
import { verifyPassword } from "@/lib/auth";
import {
  maskEmail,
  normalizeAndValidateEmail,
  normalizeAndValidatePhone,
  OTP_TTL_MS,
  sendNeonEmailOtp,
} from "@/lib/email-otp";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const emailLoginSchema = z.object({
  method: z.literal("email").optional(),
  email: z.string().min(3).max(254),
  password: z.string().min(1),
});

const phoneLoginSchema = z.object({
  method: z.literal("phone"),
  phone: z.string().trim().min(8).max(24),
});

const loginSchema = z.union([phoneLoginSchema, emailLoginSchema]);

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
        { error: "Please enter valid sign-in credentials." },
        { status: 400 }
      );
    }

    const db = getDb();
    let matchedUser: typeof users.$inferSelect | undefined;
    let isPhoneLogin = false;

    if (parsed.data.method === "phone") {
      isPhoneLogin = true;
      const phone = normalizeAndValidatePhone(parsed.data.phone);
      if (!phone) {
        return NextResponse.json(
          {
            error:
              "Please enter a valid registered 10-digit Indian mobile number or international number with country code.",
          },
          { status: 400 }
        );
      }

      const [found] = await db
        .select()
        .from(users)
        .where(and(eq(users.phone, phone), eq(users.isEval, false)))
        .limit(1);

      if (!found || !found.email) {
        return NextResponse.json(
          { error: "No account is registered with this mobile number." },
          { status: 401 }
        );
      }
      matchedUser = found;
    } else {
      const email = normalizeAndValidateEmail(parsed.data.email);
      if (!email) {
        return NextResponse.json(
          { error: "Please enter a valid email address." },
          { status: 400 }
        );
      }

      const [found] = await db
        .select()
        .from(users)
        .where(and(eq(users.email, email), eq(users.isEval, false)))
        .limit(1);

      if (
        !found ||
        !found.passwordHash ||
        !verifyPassword(parsed.data.password, found.passwordHash)
      ) {
        return NextResponse.json(
          { error: "Invalid email or password." },
          { status: 401 }
        );
      }
      matchedUser = found;
    }

    const targetEmail = matchedUser.email!;
    const otpRl = await checkRateLimit(`otp_send:${targetEmail}`, 5, 10 * 60 * 1000);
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
      email: targetEmail,
      userId: matchedUser.id,
      pendingSignup: null,
      attempts: 0,
      expiresAt,
    });

    const sent = await sendNeonEmailOtp(targetEmail, req);
    if (!sent.ok) {
      await db
        .delete(authOtpChallenges)
        .where(eq(authOtpChallenges.id, challengeId));
      return NextResponse.json(
        { error: sent.error || "Failed to send verification code." },
        { status: 502 }
      );
    }

    const displayEmail = isPhoneLogin ? maskEmail(targetEmail) : targetEmail;
    return NextResponse.json({
      otp_required: true,
      challenge_id: challengeId,
      email: displayEmail,
      expires_in_seconds: Math.round(OTP_TTL_MS / 1000),
      message: isPhoneLogin
        ? `Mobile matched. We sent a 6-digit verification code to ${displayEmail}.`
        : `We sent a 6-digit verification code to ${displayEmail}.`,
    });
  } catch (error) {
    console.error("Login error:", error);
    return NextResponse.json(
      { error: "Failed to sign in." },
      { status: 500 }
    );
  }
}

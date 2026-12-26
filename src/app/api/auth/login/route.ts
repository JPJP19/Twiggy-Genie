import crypto from "crypto";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { authOtpChallenges, users } from "@/db/schema";
import { verifyPassword } from "@/lib/auth";
import {
  normalizeAndValidateEmail,
  normalizeAndValidatePhone,
  OTP_TTL_MS,
  sendNeonEmailOtp,
} from "@/lib/email-otp";
import { geocodeAddress, normalizeCity } from "@/lib/geo";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const loginSchema = z.object({
  email: z.string().min(3).max(254),
  password: z.string().min(1),
  phone: z
    .string()
    .trim()
    .min(8, "Please enter a valid mobile number for delivery updates.")
    .max(24),
  address: z
    .string()
    .trim()
    .min(5, "Please enter your delivery address (at least 5 characters).")
    .max(250),
  city: z.string().optional(),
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
      const fields = parsed.error.flatten().fieldErrors;
      const issue = fields.phone?.[0] || fields.address?.[0];
      return NextResponse.json(
        {
          error:
            issue ||
            "Invalid email, password, mobile number, or delivery address.",
        },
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

    const targetCity = parsed.data.city?.trim()
      ? normalizeCity(parsed.data.city).city
      : user.city;
    const deliveryAddress = parsed.data.address.trim();
    const coords = geocodeAddress(targetCity, deliveryAddress);

    const challengeId = `otp_${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);

    await db.insert(authOtpChallenges).values({
      id: challengeId,
      purpose: "login",
      email,
      userId: user.id,
      pendingSignup: {
        passwordHash: user.passwordHash,
        name: user.name,
        city: targetCity,
        address: deliveryAddress,
        lat: coords.lat,
        lng: coords.lng,
        diet: user.diet,
        allergens: user.allergens ?? [],
        budget: user.budget,
        phone,
      },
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

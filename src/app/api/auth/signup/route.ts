import crypto from "crypto";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { authOtpChallenges, users } from "@/db/schema";
import { hashPassword, validatePasswordStrength } from "@/lib/auth";
import {
  normalizeAndValidateEmail,
  normalizeAndValidatePhone,
  OTP_TTL_MS,
  sendNeonEmailOtp,
} from "@/lib/email-otp";
import { geocodeAddress, normalizeCity } from "@/lib/geo";
import { normalizeAllergenList, normalizeDiet } from "@/lib/guardrails";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";

const signupSchema = z.object({
  email: z.string().min(3).max(254),
  password: z.string().min(8),
  name: z.string().min(1).max(80),
  phone: z
    .string()
    .trim()
    .min(8, "Please enter a valid mobile number for delivery contact.")
    .max(24),
  city: z.string().optional(),
  address: z
    .string()
    .trim()
    .min(5, "Please enter your delivery address (at least 5 characters).")
    .max(250),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().int().positive().max(100000).optional(),
});

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`signup:${ip}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many signup attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
    );
  }

  try {
    const body = await req.json();
    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) {
      const fields = parsed.error.flatten().fieldErrors;
      const issue = fields.phone?.[0] || fields.address?.[0];
      return NextResponse.json(
        {
          error: issue || "Invalid signup details.",
          details: parsed.error.flatten(),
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

    const strengthError = validatePasswordStrength(parsed.data.password);
    if (strengthError) {
      return NextResponse.json({ error: strengthError }, { status: 400 });
    }

    const db = getDb();
    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (existing) {
      return NextResponse.json(
        { error: "An account with this email already exists." },
        { status: 409 }
      );
    }

    const [existingPhone] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.phone, phone))
      .limit(1);

    if (existingPhone) {
      return NextResponse.json(
        { error: "An account with this mobile number already exists. Sign in with Phone + OTP instead." },
        { status: 409 }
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

    const cityInfo = normalizeCity(parsed.data.city);
    const address = parsed.data.address.trim();
    const coords = geocodeAddress(cityInfo.city, address);
    const diet = normalizeDiet(parsed.data.diet);
    const allergens = normalizeAllergenList(parsed.data.allergens ?? []);

    const challengeId = `otp_${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);

    await db.insert(authOtpChallenges).values({
      id: challengeId,
      purpose: "signup",
      email,
      userId: null,
      pendingSignup: {
        passwordHash: hashPassword(parsed.data.password),
        name: parsed.data.name.trim(),
        city: cityInfo.city,
        address,
        lat: coords.lat,
        lng: coords.lng,
        diet,
        allergens,
        budget: parsed.data.budget ?? 500,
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
        { error: sent.error || "Could not send verification code to this email." },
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
    console.error("Signup error:", error);
    return NextResponse.json(
      { error: "Failed to create account." },
      { status: 500 }
    );
  }
}

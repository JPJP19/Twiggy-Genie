import { NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { resolveUserFromRequest, toSafeUser } from "@/lib/auth";
import { normalizeAndValidatePhone } from "@/lib/email-otp";
import { checkRateLimit } from "@/lib/rate-limit";

const requestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("send"),
    phone: z.string().trim().min(8).max(24),
  }),
  z.object({
    action: z.literal("verify"),
    phone: z.string().trim().min(8).max(24),
    otp: z.string().trim().regex(/^\d{4,8}$/, "Enter the SMS verification code."),
  }),
]);

function getTwilioVerifyConfig() {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  const verifyServiceSid = process.env.TWILIO_VERIFY_SERVICE_SID?.trim();
  if (!accountSid || !authToken || !verifyServiceSid) {
    return null;
  }
  return { accountSid, authToken, verifyServiceSid };
}

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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

    const twilio = getTwilioVerifyConfig();
    if (!twilio) {
      return NextResponse.json(
        {
          error:
            "SMS OTP verification is not configured on this server. Your mobile number remains saved as unverified until validated with an SMS OTP.",
          sms_configured: false,
          phone_verified: false,
        },
        { status: 501 }
      );
    }

    const authHeader = `Basic ${Buffer.from(
      `${twilio.accountSid}:${twilio.authToken}`
    ).toString("base64")}`;

    if (parsed.data.action === "send") {
      const rl = await checkRateLimit(`sms_otp_send:${user.id}`, 5, 10 * 60 * 1000);
      if (!rl.allowed) {
        return NextResponse.json(
          { error: "Too many SMS verification requests. Please wait a few minutes." },
          { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
        );
      }

      const params = new URLSearchParams({ To: phone, Channel: "sms" });
      const res = await fetch(
        `https://verify.twilio.com/v2/Services/${twilio.verifyServiceSid}/Verifications`,
        {
          method: "POST",
          headers: {
            Authorization: authHeader,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: params.toString(),
        }
      );

      if (!res.ok) {
        return NextResponse.json(
          { error: "Failed to dispatch SMS verification code." },
          { status: 502 }
        );
      }

      return NextResponse.json({
        sms_configured: true,
        phone,
        message: `Enter the SMS verification code sent to ${phone}.`,
      });
    }

    const verifyRl = await checkRateLimit(`sms_otp_verify:${user.id}`, 10, 10 * 60 * 1000);
    if (!verifyRl.allowed) {
      return NextResponse.json(
        { error: "Too many SMS OTP attempts. Please wait and try again." },
        { status: 429, headers: { "Retry-After": String(verifyRl.retryAfterSeconds) } }
      );
    }

    const params = new URLSearchParams({
      To: phone,
      Code: parsed.data.otp,
    });
    const checkRes = await fetch(
      `https://verify.twilio.com/v2/Services/${twilio.verifyServiceSid}/VerificationCheck`,
      {
        method: "POST",
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: params.toString(),
      }
    );

    const checkData = (await checkRes.json().catch(() => ({}))) as {
      status?: string;
    };
    if (!checkRes.ok || checkData.status !== "approved") {
      return NextResponse.json(
        { error: "Invalid or expired SMS verification code." },
        { status: 401 }
      );
    }

    const [updatedUser] = await db
      .update(users)
      .set({
        phone,
        phoneVerified: true,
      })
      .where(eq(users.id, user.id))
      .returning();

    return NextResponse.json({
      sms_configured: true,
      user: toSafeUser(updatedUser),
    });
  } catch (error) {
    console.error("SMS phone verification error:", error);
    return NextResponse.json(
      { error: "Failed to verify phone number via SMS." },
      { status: 500 }
    );
  }
}

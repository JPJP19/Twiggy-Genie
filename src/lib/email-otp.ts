import { z } from "zod";

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .email();

export function normalizeAndValidateEmail(raw: string): string | null {
  const parsed = emailSchema.safeParse(raw);
  if (!parsed.success) return null;
  const email = parsed.data;
  const atIdx = email.lastIndexOf("@");
  if (atIdx <= 0) return null;
  const domain = email.slice(atIdx + 1);
  if (!domain.includes(".")) return null;
  const labels = domain.split(".");
  if (labels.some((l) => l.length === 0) || labels[labels.length - 1].length < 2) {
    return null;
  }
  return email;
}

export function normalizeAndValidatePhone(raw: string): string | null {
  const cleaned = raw.trim().replace(/[\s\-().]/g, "");
  if (/^[6-9]\d{9}$/.test(cleaned)) {
    return `+91${cleaned}`;
  }
  if (/^0([6-9]\d{9})$/.test(cleaned)) {
    return `+91${cleaned.slice(1)}`;
  }
  if (/^\+?91([6-9]\d{9})$/.test(cleaned)) {
    return `+91${cleaned.replace(/^\+?91/, "")}`;
  }
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

export function formatMaskedPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  if (phone.length <= 6) return phone;
  return `${phone.slice(0, 3)} ${"*".repeat(Math.max(2, phone.length - 7))}${phone.slice(-4)}`;
}

export function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 1) return email;
  const local = email.slice(0, at);
  const domain = email.slice(at);
  return `${local[0]}${"*".repeat(Math.min(Math.max(local.length - 1, 2), 5))}${domain}`;
}

function getNeonAuthBaseUrl(): string {
  const url = process.env.NEON_AUTH_BASE_URL?.trim().replace(/\/+$/, "");
  if (!url) {
    throw new Error("NEON_AUTH_BASE_URL is not configured.");
  }
  return url;
}

function resolveTrustedOrigin(req: Request): string {
  const rawOrigin = req.headers.get("origin")?.trim();
  if (rawOrigin) {
    try {
      const parsed = new URL(rawOrigin);
      if (
        parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "twiggy-genie-eta-seven.vercel.app"
      ) {
        return parsed.origin;
      }
    } catch {
      // ignore invalid origin header
    }
  }
  return process.env.NODE_ENV === "production"
    ? "https://twiggy-genie-eta-seven.vercel.app"
    : "http://localhost:3000";
}

export async function sendNeonEmailOtp(
  email: string,
  req: Request
): Promise<{ ok: boolean; error?: string }> {
  let baseUrl: string;
  try {
    baseUrl = getNeonAuthBaseUrl();
  } catch {
    return {
      ok: false,
      error: "Email OTP verification service is not configured.",
    };
  }

  try {
    const res = await fetch(`${baseUrl}/email-otp/send-verification-otp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: resolveTrustedOrigin(req),
      },
      body: JSON.stringify({ email, type: "sign-in" }),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      console.error("Neon send OTP failed:", res.status, bodyText);
      return {
        ok: false,
        error: "Could not send verification code to this email address.",
      };
    }

    return { ok: true };
  } catch (err) {
    console.error("Neon send OTP error:", err);
    return {
      ok: false,
      error: "Failed to reach email verification service.",
    };
  }
}

export async function verifyNeonEmailOtp(
  email: string,
  otp: string,
  req: Request
): Promise<{ ok: boolean; error?: string }> {
  let baseUrl: string;
  try {
    baseUrl = getNeonAuthBaseUrl();
  } catch {
    return {
      ok: false,
      error: "Email OTP verification service is not configured.",
    };
  }

  try {
    const res = await fetch(`${baseUrl}/sign-in/email-otp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: resolveTrustedOrigin(req),
      },
      body: JSON.stringify({ email, otp }),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        code?: string;
      };
      return {
        ok: false,
        error: data.message || "Invalid or expired verification code.",
      };
    }

    return { ok: true };
  } catch (err) {
    console.error("Neon verify OTP error:", err);
    return {
      ok: false,
      error: "Failed to verify OTP. Please try again.",
    };
  }
}

import { sql } from "drizzle-orm";
import { getDb } from "@/db";

interface Bucket {
  timestamps: number[];
}

const memoryBuckets = new Map<string, Bucket>();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

function checkInMemoryFallback(
  key: string,
  maxRequests: number,
  windowMs: number
): RateLimitResult {
  const now = Date.now();
  const cutoff = now - windowMs;
  const bucket = memoryBuckets.get(key) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((ts) => ts > cutoff);

  if (bucket.timestamps.length >= maxRequests) {
    const oldest = bucket.timestamps[0] ?? now;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((oldest + windowMs - now) / 1000)
    );
    memoryBuckets.set(key, bucket);
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  bucket.timestamps.push(now);
  memoryBuckets.set(key, bucket);
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - bucket.timestamps.length),
    retryAfterSeconds: 0,
  };
}

/**
 * Serverless-durable sliding/fixed-window rate limiter backed by PostgreSQL
 * `rate_limits` table so limits hold across cold starts and concurrent instances.
 */
export async function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
  options?: { failClosedOnDbError?: boolean }
): Promise<RateLimitResult> {
  if (!process.env.DATABASE_URL) {
    return checkInMemoryFallback(key, maxRequests, windowMs);
  }

  const failClosed =
    options?.failClosedOnDbError ?? process.env.NODE_ENV === "production";

  try {
    const db = getDb();
    const nextExpiry = new Date(Date.now() + windowMs);
    const res = await db.execute<{ count: number; window_expires_at: Date | string }>(
      sql`
        INSERT INTO rate_limits (key, count, window_expires_at)
        VALUES (${key}, 1, ${nextExpiry})
        ON CONFLICT (key) DO UPDATE SET
          count = CASE
            WHEN rate_limits.window_expires_at <= NOW() THEN 1
            ELSE rate_limits.count + 1
          END,
          window_expires_at = CASE
            WHEN rate_limits.window_expires_at <= NOW() THEN ${nextExpiry}
            ELSE rate_limits.window_expires_at
          END
        RETURNING count, window_expires_at
      `
    );

    const row = res.rows[0];
    if (!row) {
      return failClosed
        ? { allowed: false, remaining: 0, retryAfterSeconds: 60 }
        : checkInMemoryFallback(key, maxRequests, windowMs);
    }

    const count = Number(row.count);
    const expiresAtMs = new Date(row.window_expires_at).getTime();
    if (count > maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((expiresAtMs - Date.now()) / 1000)
        ),
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - count),
      retryAfterSeconds: 0,
    };
  } catch {
    if (failClosed) {
      return { allowed: false, remaining: 0, retryAfterSeconds: 60 };
    }
    return checkInMemoryFallback(key, maxRequests, windowMs);
  }
}

export function getClientIp(req: Request): string {
  const vercelIp = req.headers.get("x-vercel-forwarded-for");
  if (vercelIp) {
    const parts = vercelIp.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return "local";
}

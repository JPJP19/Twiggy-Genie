import crypto from "crypto";
import { cookies } from "next/headers";
import { eq, and, gt, isNull, or } from "drizzle-orm";
import { getDb } from "@/db";
import { apiTokens, users, type DietType } from "@/db/schema";

export type SafeUser = {
  id: string;
  email: string | null;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  budget: number;
  phone: string | null;
  phoneVerified: boolean;
  isEval: boolean;
  scopes?: string[];
};

const SESSION_COOKIE = "twiggy_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const DEFAULT_TOKEN_TTL_DAYS = 30;
const EVAL_TOKEN_TTL_HOURS = 24;

function getAuthSecret(): string {
  const secret = process.env.AUTH_SECRET?.trim();
  if (secret && secret.length >= 16) {
    return secret;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "AUTH_SECRET must be set (minimum 16 characters) in production."
    );
  }
  return "twiggy-local-dev-only-secret-key";
}

export function validatePasswordStrength(password: string): string | null {
  if (password.length < 8) {
    return "Password must be at least 8 characters long.";
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return "Password must contain at least one letter and one number.";
  }
  return null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hashHex] = stored.split(":");
  if (!salt || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function safeTokenEqual(
  provided: string | null | undefined,
  expected: string | null | undefined
): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function signSessionToken(userId: string): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const payload = Buffer.from(JSON.stringify({ uid: userId, exp })).toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", getAuthSecret())
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getAuthSecret())
    .update(payload)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    ) as { uid?: string; exp?: number };
    if (!parsed.uid || !parsed.exp) return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed.uid;
  } catch {
    return null;
  }
}

export function toSafeUser(
  row: typeof users.$inferSelect,
  scopes?: string[]
): SafeUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    address: row.address,
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: row.allergens ?? [],
    budget: row.budget,
    phone: row.phone ?? null,
    phoneVerified: row.phoneVerified ?? false,
    isEval: row.isEval,
    ...(scopes ? { scopes } : {}),
  };
}

export const ALLOWED_MCP_SCOPES = new Set([
  "mcp:read",
  "mcp:write",
  "mcp:consent",
] as const);

export type McpScope = "mcp:read" | "mcp:write" | "mcp:consent";

export function normalizeMcpScopes(scopes: unknown): McpScope[] {
  if (!Array.isArray(scopes)) return [];
  return [
    ...new Set(
      scopes.filter(
        (s): s is McpScope =>
          typeof s === "string" && ALLOWED_MCP_SCOPES.has(s as McpScope)
      )
    ),
  ];
}

export async function createBearerToken(
  userId: string,
  label = "mcp",
  options?: {
    ttlHours?: number;
    scopes?: string[];
  }
): Promise<string> {
  const db = getDb();
  const raw = `twg_${crypto.randomBytes(24).toString("hex")}`;
  const ttlHours =
    options?.ttlHours ??
    (label === "eval" ? EVAL_TOKEN_TTL_HOURS : DEFAULT_TOKEN_TTL_DAYS * 24);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  const scopes =
    options?.scopes !== undefined
      ? normalizeMcpScopes(options.scopes)
      : ["mcp:read", "mcp:write"];
  if (scopes.length === 0) {
    throw new Error("Bearer token must specify at least one valid MCP scope.");
  }

  await db.insert(apiTokens).values({
    id: crypto.randomUUID(),
    userId,
    tokenHash: hashToken(raw),
    label,
    scopes,
    expiresAt,
  });
  return raw;
}

export async function revokeBearerToken(rawToken: string): Promise<boolean> {
  const db = getDb();
  const updated = await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiTokens.tokenHash, hashToken(rawToken)),
        isNull(apiTokens.revokedAt)
      )
    )
    .returning({ id: apiTokens.id });
  return updated.length > 0;
}

export async function resolveUserFromBearer(
  authHeader: string | null
): Promise<SafeUser | null> {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return null;
  const rawToken = match[1].trim();
  if (!rawToken) return null;

  const db = getDb();
  const tokenHash = hashToken(rawToken);
  const now = new Date();

  const rows = await db
    .select({
      user: users,
      scopes: apiTokens.scopes,
    })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(
      and(
        eq(apiTokens.tokenHash, tokenHash),
        isNull(apiTokens.revokedAt),
        or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now))
      )
    )
    .limit(1);

  return rows[0]
    ? toSafeUser(rows[0].user, normalizeMcpScopes(rows[0].scopes))
    : null;
}

export async function resolveUserFromSessionCookie(): Promise<SafeUser | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(SESSION_COOKIE)?.value;
  if (!raw) return null;
  const userId = verifySessionToken(raw);
  if (!userId) return null;

  const db = getDb();
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return user ? toSafeUser(user, ["mcp:read", "mcp:write", "mcp:consent"]) : null;
}

export async function resolveUserFromRequest(
  req: Request
): Promise<SafeUser | null> {
  const authHeader = req.headers.get("authorization");
  if (authHeader) {
    return resolveUserFromBearer(authHeader);
  }
  return resolveUserFromSessionCookie();
}

export async function setSessionCookie(userId: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, signSessionToken(userId), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
}

export function signGroupParticipantToken(
  groupId: string,
  participantId: string
): string {
  const payload = `${groupId}:${participantId}`;
  const sig = crypto
    .createHmac("sha256", getAuthSecret())
    .update(`grp_part:${payload}`)
    .digest("hex");
  return `${participantId}.${sig}`;
}

export function verifyGroupParticipantToken(
  token: string | undefined | null,
  groupId: string
): string | null {
  if (!token) return null;
  const idx = token.lastIndexOf(".");
  if (idx <= 0) return null;
  const participantId = token.slice(0, idx).trim();
  const sig = token.slice(idx + 1).trim();
  if (!participantId || !sig) return null;
  const expected = crypto
    .createHmac("sha256", getAuthSecret())
    .update(`grp_part:${groupId}:${participantId}`)
    .digest("hex");
  return safeTokenEqual(sig, expected) ? participantId : null;
}

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { resolveUserFromBearer } from "@/lib/auth";
import { createTwiggyMcpServer } from "@/lib/mcp-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_TRUSTED_ORIGINS = new Set([
  "https://twiggy-genie-eta-seven.vercel.app",
]);

function isAllowedOrigin(origin: string, reqHost: string | null): boolean {
  try {
    const parsed = new URL(origin);
    if (reqHost && parsed.host === reqHost) return true;
    if (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1"
    ) {
      return true;
    }
    if (DEFAULT_TRUSTED_ORIGINS.has(parsed.origin)) {
      return true;
    }
    const extra = (process.env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return extra.includes(origin);
  } catch {
    return false;
  }
}

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  const reqHost = req.headers.get("host");
  const base: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, mcp-session-id, mcp-protocol-version",
    Vary: "Origin",
  };
  if (origin && isAllowedOrigin(origin, reqHost)) {
    base["Access-Control-Allow-Origin"] = origin;
  }
  return base;
}

function withCors(req: Request, res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(buildCorsHeaders(req))) {
    headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

async function handleMcpRequest(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");

  if (!host) {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Missing Host header." },
        id: null,
      }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  if (origin && !isAllowedOrigin(origin, host)) {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32003, message: "Origin not allowed." },
        id: null,
      }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  const user = await resolveUserFromBearer(req.headers.get("authorization"));
  if (!user) {
    return withCors(
      req,
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          error: {
            code: -32001,
            message:
              "Unauthorized: provide a valid, non-expired Bearer token from POST /api/eval/token.",
          },
          id: null,
        }),
        {
          status: 401,
          headers: {
            "Content-Type": "application/json",
            "WWW-Authenticate": "Bearer",
          },
        }
      )
    );
  }

  const server = createTwiggyMcpServer(user);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);
  try {
    const response = await transport.handleRequest(req);
    return withCors(req, response);
  } finally {
    await transport.close().catch(() => {});
    await server.close().catch(() => {});
  }
}

export async function OPTIONS(req: Request) {
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (origin && !isAllowedOrigin(origin, host)) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
}

export async function POST(req: Request) {
  return handleMcpRequest(req);
}

export async function GET(req: Request) {
  return handleMcpRequest(req);
}

export async function DELETE(req: Request) {
  return handleMcpRequest(req);
}

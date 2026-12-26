import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveUserFromRequest } from "@/lib/auth";
import { CommerceError, confirmOrderQuote } from "@/lib/commerce";
import { assertMcpScope } from "@/lib/mcp-server";

const confirmSchema = z.object({
  expected_total: z.number().positive(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (req.headers.get("authorization")) {
    try {
      assertMcpScope(user.scopes, "mcp:consent");
    } catch (err) {
      if (err instanceof CommerceError) {
        return NextResponse.json(
          { error: err.code, message: err.message, details: err.details },
          { status: err.status }
        );
      }
      throw err;
    }
  }

  try {
    const { id } = await context.params;
    const body = await req.json();
    const parsed = confirmSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "expected_total is required." },
        { status: 400 }
      );
    }

    const confirmed = await confirmOrderQuote(
      user,
      id,
      parsed.data.expected_total
    );
    return NextResponse.json(confirmed);
  } catch (err) {
    if (err instanceof CommerceError) {
      return NextResponse.json(
        { error: err.code, message: err.message, details: err.details },
        { status: err.status }
      );
    }
    console.error("Confirm quote error:", err);
    return NextResponse.json(
      { error: "Failed to confirm order quote." },
      { status: 500 }
    );
  }
}

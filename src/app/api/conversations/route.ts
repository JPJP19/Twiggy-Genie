import crypto from "crypto";
import { NextResponse } from "next/server";
import { asc, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { chatMessages, conversations } from "@/db/schema";
import { resolveUserFromRequest } from "@/lib/auth";

export async function GET(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getDb();
  const list = await db
    .select()
    .from(conversations)
    .where(eq(conversations.userId, user.id))
    .orderBy(desc(conversations.updatedAt))
    .limit(20);

  let activeMessages: (typeof chatMessages.$inferSelect)[] = [];
  if (list.length > 0) {
    activeMessages = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.conversationId, list[0].id))
      .orderBy(asc(chatMessages.createdAt));
  }

  return NextResponse.json(
    {
      conversations: list,
      active_conversation_id: list[0]?.id ?? null,
      messages: activeMessages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        toolInvocations: m.toolInvocations ?? [],
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export async function POST(req: Request) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as { title?: string };
  const db = getDb();
  const id = `conv_${crypto.randomUUID()}`;
  const [created] = await db
    .insert(conversations)
    .values({
      id,
      userId: user.id,
      title: body.title?.trim().slice(0, 80) || "New Chat",
    })
    .returning();

  return NextResponse.json({ conversation: created }, { status: 201 });
}

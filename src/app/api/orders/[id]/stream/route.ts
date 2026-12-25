import { resolveUserFromRequest } from "@/lib/auth";
import { CommerceError, trackOrder } from "@/lib/commerce";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const { id } = await context.params;

  try {
    await trackOrder(user, id);
  } catch (err) {
    if (err instanceof CommerceError) {
      return new Response(
        JSON.stringify({ error: err.code, message: err.message }),
        { status: err.status, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ error: "Failed to stream order." }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const sendUpdate = (payload: unknown) => {
        if (closed) return;
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)
        );
      };

      let lastStatus = "";
      const started = Date.now();
      const maxDurationMs = 90_000;

      while (!closed && Date.now() - started < maxDurationMs) {
        try {
          const snapshot = await trackOrder(user, id);
          if (snapshot.status !== lastStatus) {
            lastStatus = snapshot.status;
            sendUpdate(snapshot);
          }
          if (
            snapshot.status === "DELIVERED" ||
            snapshot.status === "CANCELLED"
          ) {
            break;
          }
        } catch {
          break;
        }
        await new Promise((r) => setTimeout(r, 3000));
      }

      if (!closed) {
        controller.close();
      }
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

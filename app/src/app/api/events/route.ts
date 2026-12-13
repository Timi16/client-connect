import { userRoute } from "@/server/auth";
import { core } from "@/server/core";

/** Streams this user's machine list, once on connect and again after every change. */
export const GET = userRoute((request, _context, user) => {
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const push = (text: string) => { try { controller.enqueue(encoder.encode(text)); } catch { stop(); } };
      const send = () => push(`data: ${JSON.stringify(core().snapshot(user.id))}\n\n`);
      const heartbeat = setInterval(() => push(": keep-alive\n\n"), 20_000);
      stop = () => {
        clearInterval(heartbeat);
        core().off("change", send);
        try { controller.close(); } catch { /* already closed */ }
      };
      request.signal.addEventListener("abort", stop);
      core().on("change", send);
      send();
    },
    cancel() { stop(); },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
  });
});

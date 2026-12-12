import { operatorRoute } from "@/server/auth";
import { core } from "@/server/core";

/** Streams the full machine list, once on connect and again after every change. */
export const GET = operatorRoute((request) => {
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const push = (text: string) => { try { controller.enqueue(encoder.encode(text)); } catch { stop(); } };
      const send = () => push(`data: ${JSON.stringify(core().snapshot())}\n\n`);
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

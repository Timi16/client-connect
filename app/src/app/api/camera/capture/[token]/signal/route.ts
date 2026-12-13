import { core } from "@/server/core";
import { cameraRoute } from "@/server/device";

type Context = { params: Promise<{ token: string }> };

/** Polled by the device page for the administrator's WebRTC offer. */
export const GET = cameraRoute<Context>(async (_request, { params }) =>
  Response.json(core().cameraCaptureSignal((await params).token)));

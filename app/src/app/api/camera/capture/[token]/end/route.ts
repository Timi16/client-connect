import { core } from "@/server/core";
import { cameraRoute } from "@/server/device";

type Context = { params: Promise<{ token: string }> };

/** POST so `navigator.sendBeacon` can stop sharing when the tab is closed. */
export const POST = cameraRoute<Context>(async (_request, { params }) =>
  Response.json({ session: core().endCameraCapture((await params).token) }));

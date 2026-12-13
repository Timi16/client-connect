import { core } from "@/server/core";
import { deviceRoute } from "@/server/device";

type Context = { params: Promise<{ id: string }> };

/** The local agent can end a session it started, for example when its window closes. */
export const POST = deviceRoute<Context>(async (_request, { params }, device) =>
  Response.json({ session: core().endCameraDevice(device, (await params).id) }));

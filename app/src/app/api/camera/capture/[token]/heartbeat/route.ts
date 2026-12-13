import { core } from "@/server/core";
import { cameraRoute } from "@/server/device";

type Context = { params: Promise<{ token: string }> };

export const POST = cameraRoute<Context>(async (_request, { params }) =>
  Response.json({ session: core().cameraHeartbeat((await params).token) }));

import { core } from "@/server/core";
import { deviceRoute } from "@/server/device";

/** Device-authenticated endpoint that ends this machine's remote sessions. */
export const POST = deviceRoute(async (_request, _context, device) =>
  Response.json({ ended: await core().endDeviceSessions(device) }));

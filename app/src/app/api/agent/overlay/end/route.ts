import { core } from "@/server/core";
import { deviceRoute } from "@/server/device";

/** The local user clicked End remote support on the maintenance overlay. */
export const POST = deviceRoute(async (_request, _context, device) =>
  Response.json({ ended: await core().endDeviceSessions(device) }));

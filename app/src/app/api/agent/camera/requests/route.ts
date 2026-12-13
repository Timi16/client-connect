import { core } from "@/server/core";
import { deviceRoute } from "@/server/device";

/** The camera companion polls this for administrator-started sessions. */
export const GET = deviceRoute(async (_request, _context, device) =>
  Response.json({ requests: core().cameraStartRequests(device) }));

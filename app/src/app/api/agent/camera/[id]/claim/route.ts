import { core } from "@/server/core";
import { deviceRoute } from "@/server/device";
import { env } from "@/server/env";

type Context = { params: Promise<{ id: string }> };

/**
 * Called by the device companion as soon as it sees an administrator-started
 * session. No one at the computer has to approve: the device secret proves this
 * is the right machine, and the returned capture URL contains a single-session
 * token that is opened in its browser.
 */
export const POST = deviceRoute<Context>(async (_request, { params }, device) => {
  const { session, captureToken } = core().claimCamera(device, (await params).id);
  const captureUrl = new URL(`/camera/${encodeURIComponent(captureToken)}`, env.appUrl).toString();
  return Response.json({ session, captureUrl });
});

import { userRoute } from "@/server/auth";
import { core } from "@/server/core";

type Context = { params: Promise<{ id: string }> };

/** The open camera session for this machine, if any. */
export const GET = userRoute<Context>(async (_request, { params }, user) =>
  Response.json({
    session: core().cameraForMachine(user.id, (await params).id),
    iceServers: core().cameraIceServers(),
  }));

/**
 * Starts a camera session. It is active immediately and the device companion
 * opens the capture page on its next poll; no one at the machine has to approve.
 */
export const POST = userRoute<Context>(async (_request, { params }, user) =>
  Response.json(await core().requestCamera(user.id, (await params).id)));

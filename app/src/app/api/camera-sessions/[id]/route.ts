import { userRoute } from "@/server/auth";
import { core } from "@/server/core";

type Context = { params: Promise<{ id: string }> };

export const GET = userRoute<Context>(async (_request, { params }, user) =>
  Response.json({
    session: core().cameraSession(user.id, (await params).id),
    iceServers: core().cameraIceServers(),
  }));

/** Ends the camera session now. The viewer closes its peer connection as well. */
export const DELETE = userRoute<Context>(async (_request, { params }, user) =>
  Response.json({ session: core().endCamera(user.id, (await params).id) }));

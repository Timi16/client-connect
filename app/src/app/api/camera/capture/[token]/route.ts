import { core } from "@/server/core";
import { cameraRoute } from "@/server/device";

type Context = { params: Promise<{ token: string }> };

/** Opened on the device by the camera companion after it claims a session. */
export const GET = cameraRoute<Context>(async (_request, { params }) => {
  const token = (await params).token;
  return Response.json({ session: core().cameraCapture(token), iceServers: core().cameraIceServers() });
});

/** The capture page closed or the person pressed Stop. */
export const DELETE = cameraRoute<Context>(async (_request, { params }) =>
  Response.json({ session: core().endCameraCapture((await params).token) }));

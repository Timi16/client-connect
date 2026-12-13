import { core } from "@/server/core";
import { cameraRoute, readObject } from "@/server/device";

type Context = { params: Promise<{ token: string }> };

export const POST = cameraRoute<Context>(async (request, { params }) => {
  const body = await readObject(request);
  return Response.json({ session: core().cameraAnswer((await params).token, body.sdp, body.ice) });
});

import { userRoute, UserError } from "@/server/auth";
import { core } from "@/server/core";

type Context = { params: Promise<{ id: string }> };

/** The administrator's WebRTC offer. Only accepted while the session is active. */
export const POST = userRoute<Context>(async (request, { params }, user) => {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new UserError("The camera offer is missing.");
  const { sdp, ice } = body as { sdp?: unknown; ice?: unknown };
  return Response.json({ session: core().cameraOffer(user.id, (await params).id, sdp, ice) });
});

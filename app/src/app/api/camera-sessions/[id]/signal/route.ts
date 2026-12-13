import { userRoute } from "@/server/auth";
import { core } from "@/server/core";

type Context = { params: Promise<{ id: string }> };

/** Polled by the dashboard for the device's answer and ICE candidates. */
export const GET = userRoute<Context>(async (_request, { params }, user) =>
  Response.json(core().cameraSignal(user.id, (await params).id)));

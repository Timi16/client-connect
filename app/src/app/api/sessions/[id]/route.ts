import { userRoute } from "@/server/auth";
import { core } from "@/server/core";

export const DELETE = userRoute<RouteContext<"/api/sessions/[id]">>(async (_request, { params }, user) => {
  await core().endSessionFor(user.id, (await params).id);
  return Response.json({ ok: true });
});

import { operatorRoute } from "@/server/auth";
import { core } from "@/server/core";

export const DELETE = operatorRoute<RouteContext<"/api/sessions/[id]">>(async (_request, { params }) => {
  await core().endSession((await params).id);
  return Response.json({ ok: true });
});

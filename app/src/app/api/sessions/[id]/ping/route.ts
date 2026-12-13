import { userRoute } from "@/server/auth";
import { core } from "@/server/core";

export const POST = userRoute<RouteContext<"/api/sessions/[id]/ping">>(async (_request, { params }, user) => {
  return Response.json(await core().ping(user.id, (await params).id));
});

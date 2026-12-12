import { operatorRoute } from "@/server/auth";
import { core } from "@/server/core";

export const POST = operatorRoute<RouteContext<"/api/sessions/[id]/ping">>(async (_request, { params }) => {
  return Response.json(await core().ping((await params).id));
});

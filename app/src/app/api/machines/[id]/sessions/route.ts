import { userRoute } from "@/server/auth";
import { core } from "@/server/core";

export const POST = userRoute<RouteContext<"/api/machines/[id]/sessions">>(async (_request, { params }, user) =>
  Response.json(await core().startSession(user.id, (await params).id)));

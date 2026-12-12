import { operatorRoute } from "@/server/auth";
import { core } from "@/server/core";

export const POST = operatorRoute<RouteContext<"/api/machines/[id]/sessions">>(async (_request, { params }) =>
  Response.json(await core().startSession((await params).id)));

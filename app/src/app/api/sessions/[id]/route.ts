import { userRoute, UserError } from "@/server/auth";
import { core } from "@/server/core";

type Context = RouteContext<"/api/sessions/[id]">;

export const PATCH = userRoute<Context>(async (request, { params }, user) => {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || typeof (body as { maintenance?: unknown }).maintenance !== "boolean") {
    throw new UserError("Say whether maintenance mode should be on.");
  }
  return Response.json(core().setMaintenanceMode(user.id, (await params).id, (body as { maintenance: boolean }).maintenance));
});

export const DELETE = userRoute<Context>(async (_request, { params }, user) => {
  await core().endSessionFor(user.id, (await params).id);
  return Response.json({ ok: true });
});

import { userRoute, UserError } from "@/server/auth";
import { core } from "@/server/core";

type Context = RouteContext<"/api/machines/[id]">;

const isTextOrNull = (value: unknown) => value === null || (typeof value === "string" && value.length <= 100);

export const PATCH = userRoute<Context>(async (request, { params }, user) => {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new UserError("Nothing to change.");
  const { label, enrollment, machine_type, parent_machine_id } = body;
  if (label !== undefined && !isTextOrNull(label)) throw new UserError("Names can be up to 100 characters.");
  // "revoked" is only reachable through DELETE, which also removes the agent.
  if (enrollment !== undefined && !["pending", "approved"].includes(enrollment)) throw new UserError("Unknown approval state.");
  if (machine_type !== undefined && !["physical", "vm"].includes(machine_type)) throw new UserError("Unknown machine type.");
  if (parent_machine_id !== undefined && !isTextOrNull(parent_machine_id)) throw new UserError("Unknown host machine.");
  await core().updateMachine(user.id, (await params).id, { label, enrollment, machine_type, parent_machine_id });
  return Response.json({ ok: true });
});

export const DELETE = userRoute<Context>(async (_request, { params }, user) => {
  await core().revoke(user.id, (await params).id);
  return Response.json({ ok: true });
});

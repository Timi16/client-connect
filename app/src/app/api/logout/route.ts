import { operatorRoute, signOut } from "@/server/auth";

export const POST = operatorRoute(async () => {
  await signOut();
  return Response.json({ ok: true });
});

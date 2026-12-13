import { signIn, userRoute } from "@/server/auth";
import { changePassword } from "@/server/users";

export const POST = userRoute(async (request, _context, user) => {
  const body = await request.json().catch(() => null);
  changePassword(user.id, body?.current, body?.next);
  // The change invalidates every login; keep this one signed in with a fresh cookie.
  await signIn(user.id);
  return Response.json({ ok: true });
});

import { signOut, userRoute } from "@/server/auth";
import { revokeSessions } from "@/server/users";

export const POST = userRoute(async (_request, _context, user) => {
  revokeSessions(user.id); // invalidates every login, including this one
  await signOut();
  return Response.json({ ok: true });
});

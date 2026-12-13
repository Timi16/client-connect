import { signOut, userRoute } from "@/server/auth";
import { core } from "@/server/core";

/** Deletes the account: ends sessions, removes the device group, deletes machines and the user. */
export const DELETE = userRoute(async (_request, _context, user) => {
  await core().deleteTenant(user);
  await signOut();
  return Response.json({ ok: true });
});

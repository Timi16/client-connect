import { userRoute } from "@/server/auth";
import { core } from "@/server/core";

/** Ensures this tenant's installer is built, and returns its links. */
export const POST = userRoute(async (_request, _context, user) => {
  const ready = await core().ensureInstaller(user);
  return Response.json({ ready, ...core().installerLinks(user) });
});

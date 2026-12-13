import { userRoute } from "@/server/auth";
import { core } from "@/server/core";

export const GET = userRoute((_request, _context, user) => Response.json({ sessions: core().listSessions(user.id) }));

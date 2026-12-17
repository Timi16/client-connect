import { core } from "@/server/core";
import { deviceRoute } from "@/server/device";

/** The local maintenance companion polls this to show or hide its overlay. */
export const GET = deviceRoute((request, _context, device) => {
  const shown = new URL(request.url).searchParams.get("shown") === "1";
  return Response.json(core().overlayState(device, shown));
});

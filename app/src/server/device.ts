import "server-only";
import { CameraError } from "@/lib/camera";
import { core } from "./core";
import type { CameraDevice } from "./camera-store";

/** The camera agent authenticates with a per-device bearer secret, not a browser cookie. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+([A-Za-z0-9_-]{32,256})$/i.exec(header.trim());
  return match ? match[1] : null;
}

function cameraError(error: unknown): Response | null {
  if (error instanceof CameraError || (error instanceof Error && error.name === "CameraError")) {
    const status = (error as CameraError).status;
    return Response.json({ error: error.message }, { status: status ?? 400 });
  }
  return null;
}

type DeviceHandler<C> = (request: Request, context: C, device: CameraDevice) => Promise<Response> | Response;

/** Wraps a device-only route: requires a valid camera-agent secret. */
export function deviceRoute<C = unknown>(handler: DeviceHandler<C>): (request: Request, context: C) => Promise<Response> {
  return async (request, context) => {
    try {
      const token = bearerToken(request);
      if (!token) return Response.json({ error: "Not signed in as a device." }, { status: 401 });
      const device = core().cameraDevice(token);
      return await handler(request, context, device);
    } catch (error) {
      const known = cameraError(error);
      if (known) return known;
      console.error(error);
      return Response.json({ error: "Something went wrong. Check the app logs." }, { status: 500 });
    }
  };
}

/** Wraps an unauthenticated capture-page route; the session token is its credential. */
export function cameraRoute<C = unknown>(handler: (request: Request, context: C) => Promise<Response> | Response): (request: Request, context: C) => Promise<Response> {
  return async (request, context) => {
    try {
      const response = await handler(request, context);
      response.headers.set("Cache-Control", "no-store");
      return response;
    } catch (error) {
      const known = cameraError(error);
      if (known) {
        known.headers.set("Cache-Control", "no-store");
        return known;
      }
      console.error(error);
      return Response.json({ error: "Something went wrong. Check the app logs." }, { status: 500 });
    }
  };
}

export async function readObject(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

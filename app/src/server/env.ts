import "server-only";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Start Client Connect with scripts/start.sh.`);
  return value;
}

// Read lazily: `next build` imports these modules without any configuration.
export const env = {
  get meshWsUrl() { return required("MESH_WS_URL"); },
  get meshHost() { return required("MESH_HOST"); },
  get meshTokenUser() { return required("MESH_TOKEN_USER"); },
  get meshTokenPass() { return required("MESH_TOKEN_PASS"); },
  get builderUrl() { return required("BUILDER_URL"); },
  get viewerUrl() { return required("VIEWER_URL"); },
  get appUrl() { return required("APP_URL"); },
  get databasePath() { return required("DATABASE_PATH"); },
  /** How new accounts are created: open | invite | email (verify) | closed. */
  get signupMode(): "open" | "invite" | "email" | "closed" {
    const value = (process.env.SIGNUP_MODE ?? "invite").toLowerCase();
    return value === "open" || value === "email" || value === "closed" ? value : "invite";
  },
  get sessionSecret() {
    const value = required("SESSION_SECRET");
    if (value.length < 32) throw new Error("SESSION_SECRET is too short.");
    return value;
  },
  get sessionMinutes() {
    const value = Number(process.env.SESSION_MINUTES ?? 240);
    return Number.isInteger(value) && value > 0 ? Math.min(value, 480) : 240;
  },
  /**
   * Optional WebRTC ICE servers for camera media, as a JSON array. Empty by
   * default: direct host candidates work on a LAN and need no third party. A
   * deployment that must cross restrictive NATs should set a TURN server here.
   */
  get cameraIceServers(): { urls: string | string[]; username?: string; credential?: string }[] {
    const raw = process.env.CAMERA_ICE_SERVERS;
    if (!raw) return [];
    try {
      const value: unknown = JSON.parse(raw);
      if (!Array.isArray(value)) return [];
      return value.filter((entry): entry is { urls: string | string[]; username?: string; credential?: string } =>
        !!entry && typeof entry === "object" && "urls" in entry &&
        (typeof (entry as { urls?: unknown }).urls === "string" || Array.isArray((entry as { urls?: unknown }).urls)));
    } catch {
      console.error("CAMERA_ICE_SERVERS is not valid JSON; using direct connections only.");
      return [];
    }
  },
};

/** Fails at startup rather than leaving the dashboard running without a login. */
export function checkEnv() {
  for (const key of Object.keys(env) as (keyof typeof env)[]) void env[key];
}

import "server-only";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Start Client Connect with scripts/start.sh.`);
  return value;
}

/**
 * A public STUN server lets two browsers behind ordinary home/office NATs find
 * each other. TURN is still required for restrictive (symmetric) NATs and is
 * configured with CAMERA_ICE_SERVERS; set CAMERA_ICE_SERVERS=[] to disable even
 * this default and use host candidates only.
 */
const DEFAULT_CAMERA_ICE = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];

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
   * Optional WebRTC ICE servers for camera media, as a JSON array. When unset or
   * empty, a public STUN server is used so ordinary NATs can connect. Add a TURN
   * server for restrictive NATs, or set `[]` to disable STUN and use host
   * candidates only (LAN).
   */
  get cameraIceServers(): { urls: string | string[]; username?: string; credential?: string }[] {
    const raw = process.env.CAMERA_ICE_SERVERS?.trim();
    if (!raw) return DEFAULT_CAMERA_ICE;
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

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
  get meshGroupId() { return required("MESH_GROUP_ID"); },
  get installToken() { return required("INSTALL_TOKEN"); },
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
};

/** Fails at startup rather than leaving the dashboard running without a login. */
export function checkEnv() {
  for (const key of Object.keys(env) as (keyof typeof env)[]) void env[key];
}

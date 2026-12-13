import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { env } from "./env";
import { getUser, type User } from "./users";

const COOKIE = "cc_session";
const LIFETIME_MS = 12 * 60 * 60 * 1000;

const sign = (value: string) => createHmac("sha256", env.sessionSecret).update(value).digest("hex");

function same(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Parses and verifies the cookie signature and expiry. Does not check revocation. */
async function readCookie(): Promise<{ userId: string; issued: number } | null> {
  const value = (await cookies()).get(COOKIE)?.value;
  if (!value) return null;
  const [userId, issued, expires, signature] = value.split(".");
  if (!userId || !issued || !expires || !signature) return null;
  if (!same(signature, sign(`${userId}.${issued}.${expires}`))) return null;
  if (Number(expires) <= Date.now()) return null;
  return { userId, issued: Number(issued) };
}

/** The signed-in user row, or null (also null if the account was deleted or its logins were revoked). */
export async function currentUser(): Promise<User | null> {
  const parsed = await readCookie();
  if (!parsed) return null;
  const user = getUser(parsed.userId);
  // "Sign out everywhere" and password changes move sessions_valid_from forward.
  if (!user || parsed.issued < user.sessions_valid_from) return null;
  return user;
}

/** True when there is a valid, non-revoked session. For redirecting away from the auth pages. */
export async function isSignedIn(): Promise<boolean> {
  return (await currentUser()) !== null;
}

export async function signIn(userId: string) {
  const issued = String(Date.now());
  const expires = String(Date.now() + LIFETIME_MS);
  const value = `${userId}.${issued}.${expires}.${sign(`${userId}.${issued}.${expires}`)}`;
  (await cookies()).set(COOKIE, value, {
    httpOnly: true,
    sameSite: "strict",
    secure: env.appUrl.startsWith("https:"),
    path: "/",
    maxAge: LIFETIME_MS / 1000,
  });
}

export async function signOut() {
  (await cookies()).delete(COOKIE);
}

// Login/sign-up throttling, per client address. Caddy appends the real address last.
const attempts = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 10 * 60 * 1000;

export async function allowAttempt(): Promise<boolean> {
  const address = (await headers()).get("x-forwarded-for")?.split(",").at(-1)?.trim() || "local";
  const now = Date.now();
  for (const [key, entry] of attempts) if (entry.resetAt <= now) attempts.delete(key);
  const entry = attempts.get(address) ?? { count: 0, resetAt: now + WINDOW_MS };
  entry.count += 1;
  attempts.set(address, entry);
  return entry.count <= MAX_ATTEMPTS;
}

/** An error whose message is safe and useful to show to the user. */
export class UserError extends Error {
  // Checked by name, not instanceof: Next.js bundles this module separately for
  // instrumentation and for routes, so the same class can exist twice.
  override readonly name = "UserError";
  constructor(message: string, readonly status = 400) { super(message); }
}
const isUserError = (error: unknown): error is UserError => error instanceof Error && error.name === "UserError";

type Handler<C> = (request: Request, context: C, user: User) => Promise<Response> | Response;

/** Wraps an API route: signed-in users only, with the user injected, and errors become readable JSON. */
export function userRoute<C = unknown>(handler: Handler<C>): (request: Request, context: C) => Promise<Response> {
  return async (request, context) => {
    const user = await currentUser();
    if (!user) return Response.json({ error: "Please sign in again." }, { status: 401 });
    try {
      return await handler(request, context, user);
    } catch (error) {
      if (isUserError(error)) return Response.json({ error: error.message }, { status: error.status });
      console.error(error);
      return Response.json({ error: "Something went wrong. Check the app logs." }, { status: 500 });
    }
  };
}

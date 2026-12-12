import "server-only";
import { createHmac, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { env } from "./env";

const COOKIE = "cc_operator";
const LIFETIME_MS = 12 * 60 * 60 * 1000;

const sign = (value: string) => createHmac("sha256", env.sessionSecret).update(value).digest("hex");

function same(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function isOperator(): Promise<boolean> {
  const value = (await cookies()).get(COOKIE)?.value;
  if (!value) return false;
  const [expires, signature] = value.split(".");
  if (!expires || !signature || !same(signature, sign(expires))) return false;
  return Number(expires) > Date.now();
}

export function checkPassword(password: string): boolean {
  const [salt, hash] = env.passwordHash.split(":");
  return same(scryptSync(password, Buffer.from(salt, "hex"), 32).toString("hex"), hash);
}

export async function signIn() {
  const expires = String(Date.now() + LIFETIME_MS);
  (await cookies()).set(COOKIE, `${expires}.${sign(expires)}`, {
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

// Login throttling, per client address. Caddy appends the real address last.
const attempts = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 8;
const WINDOW_MS = 10 * 60 * 1000;

export async function allowLoginAttempt(): Promise<boolean> {
  const address = (await headers()).get("x-forwarded-for")?.split(",").at(-1)?.trim() || "local";
  const now = Date.now();
  for (const [key, entry] of attempts) if (entry.resetAt <= now) attempts.delete(key);
  const entry = attempts.get(address) ?? { count: 0, resetAt: now + WINDOW_MS };
  entry.count += 1;
  attempts.set(address, entry);
  return entry.count <= MAX_ATTEMPTS;
}

type Handler<C> = (request: Request, context: C) => Promise<Response> | Response;

/** An error whose message is safe and useful to show to the operator. */
export class UserError extends Error {
  // Checked by name, not instanceof: Next.js bundles this module separately for
  // instrumentation and for routes, so the same class can exist twice.
  override readonly name = "UserError";
  constructor(message: string, readonly status = 400) { super(message); }
}
const isUserError = (error: unknown): error is UserError => error instanceof Error && error.name === "UserError";

/** Wraps an API route: operator only, and errors become readable JSON. */
export function operatorRoute<C = unknown>(handler: Handler<C>): Handler<C> {
  return async (request, context) => {
    if (!(await isOperator())) return Response.json({ error: "Please sign in again." }, { status: 401 });
    try {
      return await handler(request, context);
    } catch (error) {
      if (isUserError(error)) return Response.json({ error: error.message }, { status: error.status });
      console.error(error);
      return Response.json({ error: "Something went wrong. Check the app logs." }, { status: 500 });
    }
  };
}

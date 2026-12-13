import "server-only";
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { db } from "./db";
import { env } from "./env";
import { UserError } from "./auth";

export interface User {
  id: string;
  email: string;
  name: string | null;
  mesh_group_id: string | null;
  install_token: string;
  email_verified: number;
  sessions_valid_from: number;
  created_at: number;
}

interface UserRow extends User {
  password_hash: string;
}

const PUBLIC = "id, email, name, mesh_group_id, install_token, email_verified, sessions_valid_from, created_at";

// --- Passwords (scrypt, stored as salt:hash in hex) ---

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

function passwordMatches(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const computed = scryptSync(password, Buffer.from(salt, "hex"), 32);
  const expected = Buffer.from(hash, "hex");
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

// --- Lookups ---

export function getUser(id: string): User | null {
  return (db().prepare(`SELECT ${PUBLIC} FROM users WHERE id = ?`).get(id) as User | undefined) ?? null;
}

export function getUserByEmail(email: string): User | null {
  return (db().prepare(`SELECT ${PUBLIC} FROM users WHERE email = ?`).get(email.toLowerCase()) as User | undefined) ?? null;
}

/** Used by the camera agent to prove which tenant this computer belongs to. */
export function getUserByInstallToken(token: string): User | null {
  if (typeof token !== "string" || token.length < 8) return null;
  return (db().prepare(`SELECT ${PUBLIC} FROM users WHERE install_token = ?`).get(token) as User | undefined) ?? null;
}

export function setMeshGroup(userId: string, meshGroupId: string) {
  db().prepare("UPDATE users SET mesh_group_id = ? WHERE id = ?").run(meshGroupId, userId);
}

// --- Validation ---

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function cleanEmail(value: unknown): string {
  if (typeof value !== "string" || value.length > 254 || !EMAIL.test(value.trim())) {
    throw new UserError("Enter a valid email address.");
  }
  return value.trim().toLowerCase();
}

function checkPassword(value: unknown): string {
  if (typeof value !== "string" || value.length < 8) throw new UserError("Use a password of at least 8 characters.");
  if (value.length > 256) throw new UserError("That password is too long.");
  return value;
}

// --- Invites (used when SIGNUP_MODE = invite) ---

export function createInvite(): string {
  const code = randomBytes(9).toString("base64url");
  db().prepare("INSERT INTO invites (code, created_at) VALUES (?, ?)").run(code, Date.now());
  return code;
}

function consumeInvite(code: unknown, userId: string) {
  if (typeof code !== "string" || !code) throw new UserError("An invite code is required to sign up.");
  const row = db().prepare("SELECT code, used_by FROM invites WHERE code = ?").get(code) as { used_by: string | null } | undefined;
  if (!row) throw new UserError("That invite code is not valid.");
  if (row.used_by) throw new UserError("That invite code has already been used.");
  db().prepare("UPDATE invites SET used_by = ?, used_at = ? WHERE code = ?").run(userId, Date.now(), code);
}

// --- Account creation ---

export interface SignUpInput {
  email: unknown;
  password: unknown;
  name?: unknown;
  invite?: unknown;
}

/**
 * Creates an account, honouring SIGNUP_MODE. The MeshCentral device group is not
 * created here; core.ensureTenant() provisions it the first time the user needs it,
 * so signup still works when MeshCentral is briefly unreachable.
 */
export function signUp(input: SignUpInput): User {
  const email = cleanEmail(input.email);
  const password = checkPassword(input.password);
  const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 120) : null;

  if (env.signupMode === "closed") throw new UserError("Sign-ups are closed right now.", 403);
  if (getUserByEmail(email)) throw new UserError("An account with that email already exists.", 409);

  const id = randomUUID();
  const installToken = randomBytes(12).toString("hex");
  const emailVerified = env.signupMode === "email" ? 0 : 1;

  db().prepare(`INSERT INTO users (id, email, name, password_hash, install_token, email_verified, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, email, name, hashPassword(password), installToken, emailVerified, Date.now());

  if (env.signupMode === "invite") {
    try {
      consumeInvite(input.invite, id);
    } catch (error) {
      db().prepare("DELETE FROM users WHERE id = ?").run(id); // roll back the half-made account
      throw error;
    }
  }

  return getUser(id)!;
}

/** Invalidates every existing login for this user (used by "sign out everywhere" and password changes). */
export function revokeSessions(userId: string) {
  db().prepare("UPDATE users SET sessions_valid_from = ? WHERE id = ?").run(Date.now(), userId);
}

/** Changes the password after checking the current one, then invalidates other logins. */
export function changePassword(userId: string, current: unknown, next: unknown) {
  const row = db().prepare("SELECT password_hash FROM users WHERE id = ?").get(userId) as { password_hash: string } | undefined;
  if (!row || !passwordMatches(typeof current === "string" ? current : "", row.password_hash)) {
    throw new UserError("Your current password is not correct.", 401);
  }
  const password = checkPassword(next);
  db().prepare("UPDATE users SET password_hash = ?, sessions_valid_from = ? WHERE id = ?")
    .run(hashPassword(password), Date.now(), userId);
}

/** Returns the user if the email and password match, otherwise null. */
export function authenticate(email: unknown, password: unknown): User | null {
  if (typeof email !== "string" || typeof password !== "string") return null;
  const row = db().prepare(`SELECT ${PUBLIC}, password_hash FROM users WHERE email = ?`)
    .get(email.trim().toLowerCase()) as UserRow | undefined;
  if (!row || !passwordMatches(password, row.password_hash)) return null;
  const { password_hash: _ignored, ...user } = row;
  return user;
}

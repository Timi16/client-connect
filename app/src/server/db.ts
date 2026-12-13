import "server-only";
import { DatabaseSync } from "node:sqlite";
import { env } from "./env";

/**
 * Multi-tenant schema. Every machine belongs to exactly one user (its tenant),
 * and a remote session belongs to the machine's owner. Isolation is enforced in
 * the app: every query is scoped by user_id. A user's machines live in their own
 * MeshCentral device group (users.mesh_group_id), so a node's group tells us who
 * owns it during sync.
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT,
    password_hash TEXT NOT NULL,
    mesh_group_id TEXT UNIQUE,
    install_token TEXT NOT NULL UNIQUE,
    email_verified INTEGER NOT NULL DEFAULT 0,
    sessions_valid_from INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS invites (
    code TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    used_at INTEGER
  ) STRICT;

  CREATE TABLE IF NOT EXISTS machines (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    hostname TEXT NOT NULL,
    label TEXT,
    operating_system TEXT,
    status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','unknown')),
    enrollment TEXT NOT NULL DEFAULT 'pending' CHECK (enrollment IN ('pending','approved','revoked')),
    last_seen INTEGER,
    machine_type TEXT NOT NULL DEFAULT 'physical' CHECK (machine_type IN ('physical','vm')),
    parent_machine_id TEXT REFERENCES machines(id) ON DELETE SET NULL,
    meshcentral_device_id TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS remote_sessions (
    id TEXT PRIMARY KEY,
    machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
    mesh_share_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ended_at INTEGER,
    status TEXT NOT NULL CHECK (status IN ('active','ending','ended','expired'))
  ) STRICT;

  CREATE INDEX IF NOT EXISTS remote_sessions_open ON remote_sessions(status) WHERE ended_at IS NULL;
`;

/** Adds a column to a table if an older database does not have it yet. */
function addColumn(database: DatabaseSync, table: string, column: string, definition: string) {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[];
  if (!columns.some((c) => c.name === column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function migrate(database: DatabaseSync) {
  database.exec(SCHEMA);
  // Upgrade a single-tenant database created before accounts existed: the column
  // must exist before the index that uses it, hence after SCHEMA rather than in it.
  addColumn(database, "machines", "user_id", "TEXT REFERENCES users(id) ON DELETE CASCADE");
  addColumn(database, "users", "sessions_valid_from", "INTEGER NOT NULL DEFAULT 0");
  database.exec("CREATE INDEX IF NOT EXISTS machines_by_user ON machines(user_id)");
}

const store = globalThis as unknown as { __ccDb?: DatabaseSync };

export function db(): DatabaseSync {
  if (!store.__ccDb) {
    const database = new DatabaseSync(env.databasePath);
    database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    migrate(database);
    store.__ccDb = database;
  }
  return store.__ccDb;
}

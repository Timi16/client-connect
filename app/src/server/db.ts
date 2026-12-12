import "server-only";
import { DatabaseSync } from "node:sqlite";
import { env } from "./env";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS machines (
    id TEXT PRIMARY KEY,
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

const store = globalThis as unknown as { __ccDb?: DatabaseSync };

export function db(): DatabaseSync {
  if (!store.__ccDb) {
    const database = new DatabaseSync(env.databasePath);
    database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    database.exec(SCHEMA);
    store.__ccDb = database;
  }
  return store.__ccDb;
}

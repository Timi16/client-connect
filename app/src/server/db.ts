import "server-only";
import { DatabaseSync } from "node:sqlite";
import { env } from "./env";
import { SCHEMA } from "./schema";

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
  addColumn(database, "remote_sessions", "device_confirmed_at", "INTEGER");
  addColumn(database, "remote_sessions", "maintenance_mode", "INTEGER NOT NULL DEFAULT 0");
  addColumn(database, "remote_sessions", "maintenance_started_at", "INTEGER");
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

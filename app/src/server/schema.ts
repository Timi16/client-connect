/**
 * Database schema. Kept out of db.ts so the camera store can be tested without
 * importing the Next.js-only `server-only` marker.
 *
 * Multi-tenant rules:
 *  - every machine belongs to one user (its tenant);
 *  - a remote or camera session belongs to that machine and that user;
 *  - device credentials are bound to one MeshCentral node id.
 */
export const SCHEMA = `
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
    status TEXT NOT NULL CHECK (status IN ('active','ending','ended','expired')),
    -- Last time the device companion confirmed that a verified local
    -- maintenance notice was actually displayed for this session.
    device_confirmed_at INTEGER,
    -- Operator-controlled switch: show the local maintenance notice while
    -- this session is connected. The notice is a five-minute window once
    -- switched on. Off by default until toggled in the dashboard.
    maintenance_mode INTEGER NOT NULL DEFAULT 0 CHECK (maintenance_mode IN (0,1)),
    -- When maintenance mode was last switched on; anchors the five-minute
    -- notice window and the confirmation timeout inside that window.
    maintenance_started_at INTEGER
  ) STRICT;

  -- One installed camera agent per machine. The secret is generated on the
  -- Windows device and never leaves it except as a SHA-256 hash.
  CREATE TABLE IF NOT EXISTS camera_devices (
    machine_id TEXT PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
    secret_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_seen INTEGER
  ) STRICT;

  -- A camera session is started by an administrator and is 'active' at once.
  -- The device companion only claims it (binding capture_token_hash) before it
  -- opens the capture page; it does not decide whether the camera may start.
  CREATE TABLE IF NOT EXISTS camera_sessions (
    id TEXT PRIMARY KEY,
    machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending','active','denied','ended','expired')),
    capture_token_hash TEXT UNIQUE,
    created_at INTEGER NOT NULL,
    accepted_at INTEGER,
    ended_at INTEGER,
    expires_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    offer_sdp TEXT,
    answer_sdp TEXT,
    offer_ice TEXT NOT NULL DEFAULT '[]',
    answer_ice TEXT NOT NULL DEFAULT '[]',
    end_reason TEXT
  ) STRICT;

  CREATE INDEX IF NOT EXISTS remote_sessions_open ON remote_sessions(status) WHERE ended_at IS NULL;
  CREATE INDEX IF NOT EXISTS camera_sessions_open ON camera_sessions(status) WHERE ended_at IS NULL;
  CREATE INDEX IF NOT EXISTS camera_sessions_by_machine ON camera_sessions(machine_id);
  CREATE INDEX IF NOT EXISTS camera_sessions_by_user ON camera_sessions(user_id);
`;

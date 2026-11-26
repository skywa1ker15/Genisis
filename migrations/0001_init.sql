-- GENESIS schema, phase 1. Every statement is idempotent.

-- Single-row pointer to the current world. `version` only ever moves by
-- compare-and-swap, so a half-finished run can never become the live world.
CREATE TABLE IF NOT EXISTS world_meta (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  version       INTEGER NOT NULL DEFAULT 0,
  sim_tick      INTEGER NOT NULL DEFAULT 0,
  seed          INTEGER,
  size          INTEGER,
  genesis_at    INTEGER,
  last_run_at   INTEGER,
  lease_owner   TEXT,
  lease_expires INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO world_meta (id) VALUES (1);

-- Compressed world checkpoints, split into chunks.
CREATE TABLE IF NOT EXISTS snapshots (
  version     INTEGER PRIMARY KEY,
  sim_tick    INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  day         TEXT    NOT NULL,
  keep_daily  INTEGER NOT NULL DEFAULT 0,
  raw_bytes   INTEGER NOT NULL,
  gz_bytes    INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  sha256      TEXT    NOT NULL
);
CREATE TABLE IF NOT EXISTS snapshot_chunks (
  version INTEGER NOT NULL,
  idx     INTEGER NOT NULL,
  data    TEXT    NOT NULL,
  PRIMARY KEY (version, idx)
);

-- The chronicle: every event the simulation actually produced.
CREATE TABLE IF NOT EXISTS events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  version      INTEGER NOT NULL,
  sim_tick     INTEGER NOT NULL,
  real_time    INTEGER NOT NULL,
  type         TEXT    NOT NULL,
  significance INTEGER NOT NULL,
  title        TEXT    NOT NULL,
  detail       TEXT    NOT NULL DEFAULT '{}',
  x            INTEGER,
  y            INTEGER,
  ref_kind     TEXT,
  ref_id       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_events_tick ON events (sim_tick DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_events_version ON events (version);

-- One row of world statistics per committed run.
CREATE TABLE IF NOT EXISTS stats (
  version   INTEGER PRIMARY KEY,
  sim_tick  INTEGER NOT NULL,
  real_time INTEGER NOT NULL,
  data      TEXT    NOT NULL
);

-- Execution log for monitoring and missed-run detection.
CREATE TABLE IF NOT EXISTS runs (
  run_id       TEXT PRIMARY KEY,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT    NOT NULL,
  trigger      TEXT,
  base_version INTEGER,
  new_version  INTEGER,
  ticks        INTEGER,
  sim_ms       INTEGER,
  gap_ms       INTEGER,
  missed_runs  INTEGER NOT NULL DEFAULT 0,
  note         TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_started ON runs (started_at DESC);

-- The observer's login. The stored value is a hash of a client-stretched key,
-- never the passphrase itself.
CREATE TABLE IF NOT EXISTS auth (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  salt       TEXT    NOT NULL,
  key_hash   TEXT    NOT NULL,
  iterations INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket       TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL
);

-- Phase 2: a recording of the last stretch of the newest run, for playback in the app.
-- Its chunks live in snapshot_chunks with idx >= 1000. Only the newest replay is kept.
CREATE TABLE IF NOT EXISTS replays (
  version     INTEGER PRIMARY KEY,
  start_tick  INTEGER NOT NULL,
  end_tick    INTEGER NOT NULL,
  frames      INTEGER NOT NULL,
  raw_bytes   INTEGER NOT NULL,
  gz_bytes    INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  sha256      TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS links (
  slug       TEXT PRIMARY KEY,
  url        TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scans (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  slug    TEXT NOT NULL,
  ts      INTEGER NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  region  TEXT NOT NULL DEFAULT '',
  device  TEXT NOT NULL DEFAULT '',
  os      TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_scans_slug_ts ON scans (slug, ts);

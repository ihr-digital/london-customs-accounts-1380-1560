CREATE TABLE IF NOT EXISTS hits (
  day  TEXT NOT NULL,            -- UTC, YYYY-MM-DD
  path TEXT NOT NULL,            -- a page from the whitelist, or "other"
  kind TEXT NOT NULL,            -- view | tab | download
  name TEXT NOT NULL,            -- "-" for a view; the tab; the file type
  n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path, kind, name)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS dims (
  day   TEXT NOT NULL,
  dim   TEXT NOT NULL,           -- ref | country (page views only)
  value TEXT NOT NULL,
  n     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, dim, value)
) WITHOUT ROWID;

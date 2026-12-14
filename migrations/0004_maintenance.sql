ALTER TABLE repos ADD COLUMN notify INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0, 1));
ALTER TABLE repos ADD COLUMN notify_snapshots INTEGER NOT NULL DEFAULT 0 CHECK (notify_snapshots IN (0, 1));
ALTER TABLE repos ADD COLUMN keep_builds INTEGER;
ALTER TABLE repos ADD COLUMN snapshot_age INTEGER;

CREATE TABLE downloads (
  repo TEXT NOT NULL,
  artifact_path TEXT NOT NULL,
  version TEXT NOT NULL,
  day INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (repo, artifact_path, version, day)
) STRICT;

CREATE TABLE download_flushes (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
) STRICT;
CREATE INDEX download_flushes_at ON download_flushes(at);

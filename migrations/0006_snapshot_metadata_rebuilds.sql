CREATE TABLE snapshot_metadata_rebuilds (
  repo TEXT NOT NULL REFERENCES repos(name),
  artifact_path TEXT NOT NULL,
  version TEXT NOT NULL,
  queued_at INTEGER NOT NULL,
  PRIMARY KEY (repo, artifact_path, version)
) STRICT;
CREATE INDEX snapshot_metadata_rebuilds_queued ON snapshot_metadata_rebuilds(queued_at);

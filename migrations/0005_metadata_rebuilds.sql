CREATE TABLE metadata_rebuilds (
  repo TEXT NOT NULL REFERENCES repos(name),
  artifact_path TEXT NOT NULL,
  queued_at INTEGER NOT NULL,
  PRIMARY KEY (repo, artifact_path)
) STRICT;
CREATE INDEX metadata_rebuilds_queued ON metadata_rebuilds(queued_at);

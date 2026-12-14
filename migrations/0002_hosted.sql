INSERT INTO repos (name, kind, policy, public) VALUES
  ('releases', 'hosted', 'release', 1),
  ('snapshots', 'hosted', 'snapshot', 1),
  ('private', 'hosted', 'mixed', 0);

CREATE TABLE tokens (
  name TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  admin INTEGER NOT NULL DEFAULT 0 CHECK (admin IN (0, 1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER,
  last_used_at INTEGER
) STRICT;

CREATE TABLE permissions (
  token TEXT NOT NULL REFERENCES tokens(name),
  repo TEXT NOT NULL REFERENCES repos(name),
  path_prefix TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'write', 'manage')),
  PRIMARY KEY (token, repo, path_prefix)
) STRICT;

CREATE TABLE settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE audit (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  action TEXT NOT NULL,
  actor TEXT,
  target TEXT
) STRICT;
CREATE INDEX audit_at ON audit(at);

CREATE TABLE files (
  key TEXT PRIMARY KEY,
  repo TEXT NOT NULL REFERENCES repos(name),
  artifact_path TEXT,
  version TEXT,
  size INTEGER NOT NULL CHECK (size >= 0),
  uploaded_at INTEGER NOT NULL,
  uploader TEXT
) STRICT;
CREATE INDEX files_version ON files(repo, artifact_path, version);

CREATE TABLE versions (
  repo TEXT NOT NULL REFERENCES repos(name),
  artifact_path TEXT NOT NULL,
  version TEXT NOT NULL,
  deployed_at INTEGER NOT NULL,
  PRIMARY KEY (repo, artifact_path, version)
) STRICT;

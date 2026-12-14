ALTER TABLE repos ADD COLUMN upstream_url TEXT;
ALTER TABLE repos ADD COLUMN upstream_secret TEXT;
ALTER TABLE repos ADD COLUMN allow_groups TEXT NOT NULL DEFAULT '[]';
ALTER TABLE repos ADD COLUMN block_groups TEXT NOT NULL DEFAULT '[]';
ALTER TABLE repos ADD COLUMN metadata_ttl INTEGER;
ALTER TABLE repos ADD COLUMN negative_ttl INTEGER;
ALTER TABLE repos ADD COLUMN cache_limit INTEGER;

CREATE TABLE group_members (
  repo TEXT NOT NULL REFERENCES repos(name),
  member TEXT NOT NULL REFERENCES repos(name),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 9),
  PRIMARY KEY (repo, member),
  UNIQUE (repo, position),
  CHECK (repo <> member)
) STRICT;

INSERT INTO repos (name, kind, policy, public, upstream_url) VALUES
  ('central', 'proxy', 'mixed', 1, 'https://repo.maven.apache.org/maven2'),
  ('public', 'group', 'mixed', 1, NULL);

INSERT INTO group_members (repo, member, position) VALUES
  ('public', 'releases', 0),
  ('public', 'snapshots', 1),
  ('public', 'central', 2);

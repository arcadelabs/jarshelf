CREATE TABLE repos (
  name TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('hosted', 'proxy', 'group')),
  policy TEXT NOT NULL CHECK (policy IN ('release', 'snapshot', 'mixed')),
  public INTEGER NOT NULL CHECK (public IN (0, 1))
) STRICT;

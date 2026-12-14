import { dayMs, flushRows, statsDays } from "../config";
import { checksumSuffix, coordinates } from "../maven/path";

type Flush = { id: string; rows: [string, string, string, number, number][] };

export function recordDownload(
  request: Request, response: Response, env: Env, ctx: ExecutionContext, repo: string, item: string[],
) {
  const coords = coordinates(item);
  const name = item.at(-1);
  if (request.method === "GET" && response.status === 200 && coords && !coords.metadata && name &&
    !checksumSuffix.test(name) && !/\.(pom|module|xml|asc)$/.test(name)) {
    ctx.waitUntil(env.COUNTERS.getByName("downloads").download(repo, coords.artifactPath, coords.version, Date.now()));
  }
  return response;
}

export function countDownload(storage: DurableObjectStorage, key: string) {
  storage.sql.exec("CREATE TABLE IF NOT EXISTS download_buffer (key TEXT PRIMARY KEY, count INTEGER NOT NULL)");
  storage.sql.exec(`INSERT INTO download_buffer VALUES (?, 1)
    ON CONFLICT(key) DO UPDATE SET count = count + 1`, key);
}

export async function flushCounts(env: Env, storage: DurableObjectStorage) {
  const save = async (value: Flush) => {
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO download_flushes VALUES (?, ?)").bind(value.id, Date.now()),
      env.DB.prepare(`INSERT INTO downloads (repo, artifact_path, version, day, count)
        SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
          json_extract(value, '$[3]'), json_extract(value, '$[4]') FROM json_each(?) WHERE changes() = 1
        ON CONFLICT(repo, artifact_path, version, day) DO UPDATE SET count = downloads.count + excluded.count`)
        .bind(JSON.stringify(value.rows)),
    ]);
    storage.sql.exec("DELETE FROM download_pending WHERE id = ?", value.id);
  };

  storage.sql.exec("CREATE TABLE IF NOT EXISTS download_pending (id TEXT PRIMARY KEY, rows TEXT NOT NULL)");
  const previous = storage.sql.exec<{ id: string; rows: string }>("SELECT id, rows FROM download_pending LIMIT 1").toArray()[0];
  if (previous) await save({ id: previous.id, rows: JSON.parse(previous.rows) });
  const value = storage.transactionSync(() => {
    storage.sql.exec("CREATE TABLE IF NOT EXISTS download_buffer (key TEXT PRIMARY KEY, count INTEGER NOT NULL)");
    storage.sql.exec("CREATE TABLE IF NOT EXISTS download_pending (id TEXT PRIMARY KEY, rows TEXT NOT NULL)");
    const rows = storage.sql.exec<{ key: string; count: number }>(
      "SELECT key, count FROM download_buffer ORDER BY key LIMIT ?", flushRows,
    ).toArray();

    if (!rows.length) return undefined;
    const value = {
      id: crypto.randomUUID(),
      rows: rows.map(({ key, count }) => [...JSON.parse(key), count] as Flush["rows"][number]),
    };
    storage.sql.exec("INSERT INTO download_pending VALUES (?, ?)", value.id, JSON.stringify(value.rows));
    for (const { key } of rows) storage.sql.exec("DELETE FROM download_buffer WHERE key = ?", key);
    return value;
  });
  if (!value) return 0;
  await save(value);
  return storage.sql.exec<{ size: number }>("SELECT COUNT(*) AS size FROM download_buffer").one().size;
}

export async function statsFor(env: Env, repo: string, path: string) {
  const day = Math.floor(Date.now() / dayMs);
  const [totals, daily] = await env.DB.batch<{ version?: string; day?: number; total: number }>([
    env.DB.prepare("SELECT version, SUM(count) AS total FROM downloads WHERE repo = ? AND artifact_path = ? GROUP BY version")
      .bind(repo, path),
    env.DB.prepare("SELECT day, SUM(count) AS total FROM downloads WHERE repo = ? AND artifact_path = ? AND day > ? GROUP BY day")
      .bind(repo, path, day - statsDays),
  ]);
  return {
    totals: Object.fromEntries(totals.results.map((row) => [row.version, row.total])),
    daily: Array.from({ length: statsDays }, (_, i) => daily.results.find((row) => row.day === day - statsDays + 1 + i)?.total ?? 0),
  };
}

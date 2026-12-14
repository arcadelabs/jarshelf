import {
  checksumTextLimit, dayMs, proxyCacheLimit, proxyMetadataAge, proxyNegativeAge, proxyTimeout, storageLimit,
} from "../config";
import { checksumSuffix, coordinates } from "../maven/path";
import { contentType } from "./download";
import type { Repo } from "./download";

export type ProxyRepo = Repo & {
  upstream_url: string | null;
  upstream_secret: string | null;
  allow_groups: string;
  block_groups: string;
  metadata_ttl: number | null;
  negative_ttl: number | null;
  cache_limit: number | null;
  keep_builds: number | null;
  snapshot_age: number | null;
  notify: number;
  notify_snapshots: number;
};

type Entry = { key: string; bytes: number; expires: number; day: number; missing: number };
type ProxyResult = { status: 404; used: number; evicted?: true } | { status: 200 | 502 | 507 };

export function proxyURL(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    url.port || !url.hostname.includes(".") || /^\d+(\.\d+)+$/.test(url.hostname) ||
    /(?:^|\.)(?:localhost|local|internal|test|invalid)\.?$/.test(url.hostname)) return;
  return url;
}

export function groupAllowed(repo: ProxyRepo, item: string[]) {
  const coords = coordinates(item);
  const parts = coords?.artifactPath.split("/") ?? item.slice(0, -1);
  if (coords) parts.pop();
  const group = parts.join(".");
  const matches = (prefix: string) => group === prefix || group.startsWith(prefix + ".");
  const allow = JSON.parse(repo.allow_groups) as string[];
  const block = JSON.parse(repo.block_groups) as string[];
  return !block.some(matches) && (allow.length === 0 || allow.some(matches));
}

function mutable(item: string[]) {
  return coordinates(item)?.snapshot || item.at(-1)?.replace(checksumSuffix, "") === "maven-metadata.xml";
}

function sha1(text: string) {
  const value = text.trim().split(/\s+/, 1)[0];
  return /^[\da-f]{40}$/i.test(value) ? value.toLowerCase() : undefined;
}

async function smallText(response: Response) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      total += value.length;
      if (total > checksumTextLimit) {
        await reader.cancel();
        return "";
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

function configure(sql: SqlStorage) {
  sql.exec(`CREATE TABLE IF NOT EXISTS proxy_entries (
    key TEXT PRIMARY KEY, repo TEXT NOT NULL, bytes INTEGER NOT NULL, expires INTEGER NOT NULL,
    day INTEGER NOT NULL, missing INTEGER NOT NULL
  )`);
  sql.exec("CREATE INDEX IF NOT EXISTS proxy_lru ON proxy_entries(missing, day, key)");
  sql.exec("CREATE INDEX IF NOT EXISTS proxy_repo ON proxy_entries(repo, missing, key)");
  sql.exec("CREATE TABLE IF NOT EXISTS proxy_sources (repo TEXT PRIMARY KEY, source TEXT NOT NULL)");
}

function remember(sql: SqlStorage, repo: string, entry: Entry) {
  sql.exec(`INSERT INTO proxy_entries VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET bytes = excluded.bytes, expires = excluded.expires,
    day = excluded.day, missing = excluded.missing`,
  entry.key, repo, entry.bytes, entry.expires, entry.day, entry.missing);
}

async function evict(env: Env, sql: SqlStorage, repo: ProxyRepo, key: string, delta: number) {
  const sums = sql.exec<{ total: number; repo: number }>(`
    SELECT COALESCE(SUM(bytes), 0) AS total, COALESCE(SUM(CASE WHEN repo = ? THEN bytes ELSE 0 END), 0) AS repo
    FROM proxy_entries WHERE missing = 0`, repo.name).one();
  const cap = repo.cache_limit ?? proxyCacheLimit;
  let repoNeed = sums.repo + delta - cap;
  let totalNeed = sums.total + delta - proxyCacheLimit;
  const removed = new Set<string>();
  let freed = 0;
  if (repoNeed > 0 || totalNeed > 0) {
    for (const row of sql.exec<{ key: string; repo: string; bytes: number }>(
      "SELECT key, repo, bytes FROM proxy_entries WHERE missing = 0 AND key <> ? ORDER BY day, key", key,
    )) {
      if (repoNeed <= 0 && totalNeed <= 0) break;
      if (totalNeed <= 0 && row.repo !== repo.name) continue;
      removed.add(row.key);
      freed += row.bytes;
      totalNeed -= row.bytes;
      if (row.repo === repo.name) repoNeed -= row.bytes;
      if (removed.size >= 1000) break;
    }
  }
  if (repoNeed > 0 || totalNeed > 0) return false;
  if (removed.size > 0) {
    await env.STORAGE.delete(Array.from(removed));
    for (const name of removed) sql.exec("DELETE FROM proxy_entries WHERE key = ?", name);
    await env.COUNTERS.getByName("quota").adjust(-freed, true);
  }
  return true;
}

export async function fillProxy(
  env: Env, sql: SqlStorage, repo: ProxyRepo, item: string[], maxFetches: number,
): Promise<ProxyResult> {
  const base = repo.upstream_url && proxyURL(repo.upstream_url);
  if (!base || !groupAllowed(repo, item)) return { status: 404, used: 0 };
  const key = repo.name + "/" + item.join("/");
  configure(sql);
  const identity = JSON.stringify([base.href, repo.upstream_secret]);
  const previous = sql.exec<{ source: string }>("SELECT source FROM proxy_sources WHERE repo = ?", repo.name).toArray()[0];
  if (previous?.source !== identity) {
    sql.exec("UPDATE proxy_entries SET expires = 0 WHERE repo = ?", repo.name);
    sql.exec(`INSERT INTO proxy_sources VALUES (?, ?)
      ON CONFLICT(repo) DO UPDATE SET source = excluded.source`, repo.name, identity);
  }
  const day = Math.floor(Date.now() / dayMs);
  const entry = sql.exec<Entry>("SELECT key, bytes, expires, day, missing FROM proxy_entries WHERE key = ?", key).toArray()[0];
  if (entry && entry.expires > Date.now()) {
    if (entry.missing) return { status: 404, used: 0 };
    if (entry.day < day) sql.exec("UPDATE proxy_entries SET day = ? WHERE key = ?", day, key);
    return { status: 200 };
  }
  if (maxFetches <= 0) return { status: 404, used: 0 };

  const headers = new Headers({ "Accept-Encoding": "identity" });
  if (repo.upstream_secret) {
    if (!/^UPSTREAM_[A-Z0-9_]+$/.test(repo.upstream_secret)) return { status: 502 };
    const secret = (env as unknown as Record<string, unknown>)[repo.upstream_secret];
    if (typeof secret !== "string" || !secret) return { status: 502 };
    headers.set("Authorization", secret);
  }
  const source = base.href.replace(/\/$/, "") + "/" + item.map(encodeURIComponent).join("/");
  const fetchSource = (url: string) => fetch(url, {
    headers, redirect: "manual", signal: AbortSignal.timeout(proxyTimeout),
  });

  const sidecar = checksumSuffix.exec(key)?.[1];
  let used = 0;
  let remote: Response | undefined;
  try {
    used++;
    remote = await fetchSource(source);
    if (remote.status === 404) {
      const evicted = entry && !entry.missing ? true : undefined;
      if (entry && evicted) {
        await env.STORAGE.delete(key);
        await env.COUNTERS.getByName("quota").adjust(-entry.bytes, true);
      }
      sql.exec("DELETE FROM proxy_entries WHERE missing = 1 AND expires <= ?", Date.now());
      remember(sql, repo.name, {
        key, bytes: 0, day, expires: Date.now() + (repo.negative_ttl ?? proxyNegativeAge), missing: 1,
      });
      return { status: 404, used, evicted };
    }
    if (!remote.ok || !remote.body || remote.headers.get("Content-Type")?.startsWith("text/html")) {
      return { status: 502 };
    }

    let data: string | ReadableStream = remote.body;
    let digest: string | undefined;
    let length: number;
    if (sidecar) {
      data = await smallText(remote);
      const size = { md5: 32, sha1: 40, sha256: 64, sha512: 128 }[sidecar];
      if (!new RegExp(`^[a-f0-9]{${size}}$`, "i").test(data.trim().split(/\s+/, 1)[0])) {
        return { status: 502 };
      }
      length = new TextEncoder().encode(data).length;
    } else {
      if (used >= maxFetches) return { status: 502 };
      const size = remote.headers.get("Content-Length");
      if (size === null || !/^\d+$/.test(size)) return { status: 502 };
      length = Number(size);
      used++;
      const checksum = await fetchSource(source + ".sha1");
      if (!checksum.ok) {
        await checksum.body?.cancel();
        return { status: 502 };
      }
      digest = sha1(await smallText(checksum));
      if (!digest) return { status: 502 };
    }

    if (length > (repo.cache_limit ?? proxyCacheLimit) || length > proxyCacheLimit) return { status: 507 };
    const delta = length - (entry?.bytes ?? 0);
    if (!await evict(env, sql, repo, key, delta)) return { status: 507 };
    const quota = env.COUNTERS.getByName("quota");
    const cap = await env.DB.prepare("SELECT value FROM settings WHERE name = 'storage_limit'")
      .first<string>("value");
    const reserved = Math.max(0, delta);
    if (!await quota.reserve(reserved, cap === null ? storageLimit : Number(cap), true)) return { status: 507 };
    let object: R2Object;
    try {
      object = await env.STORAGE.put(key, data, { sha1: digest, httpMetadata: { contentType: contentType(key) } });
    } catch {
      await quota.adjust(-reserved, true);
      return { status: 502 };
    }
    const adjustment = object.size - (entry?.bytes ?? 0) - reserved;
    if (adjustment) await quota.adjust(adjustment, true);
    remember(sql, repo.name, {
      key, bytes: object.size, day,
      expires: mutable(item) ? Date.now() + (repo.metadata_ttl ?? proxyMetadataAge) : Number.MAX_SAFE_INTEGER,
      missing: 0,
    });
    return { status: 200 };
  } catch {
    return { status: 502 };
  } finally {
    if (remote?.body && !remote.bodyUsed && !remote.body.locked) await remote.body.cancel();
  }
}

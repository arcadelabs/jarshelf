import { statsFor } from "../repo/statistics";
import { hex, permits } from "../auth/token";
import type { Token } from "../auth/token";
import { apiPageSize, checksumTextLimit, directoryPageSize, storageLimit } from "../config";
import { escapeMarkup } from "../text";
import { repoPath } from "../maven/path";
import { sortVersions } from "../maven/version";
import type { ProxyRepo } from "../repo/proxy";

type Target = NonNullable<ReturnType<typeof repoPath>>;

export async function canManage(env: Env, user: Token, repo: string, path: string) {
  if (user.admin) return true;
  const { results } = await env.DB.prepare(`SELECT path_prefix FROM permissions
    WHERE token = ? AND repo = ? AND access = 'manage'`)
    .bind(user.name, repo).all<{ path_prefix: string }>();
  return results.some(({ path_prefix: prefix }) => !prefix || path === prefix || path.startsWith(prefix + "/"));
}

const visibleRepo = "(r.public = 1 OR ? = 1 OR EXISTS (SELECT 1 FROM permissions p WHERE p.repo = r.name AND p.token = ?))";

export async function repositories(env: Env, user: Token | null) {
  const { results } = await env.DB.prepare(`SELECT r.*, COALESCE(usage.bytes, 0) AS bytes
    FROM repos r LEFT JOIN (SELECT repo, SUM(size) AS bytes FROM files GROUP BY repo) usage ON usage.repo = r.name
    WHERE (${visibleRepo} OR ? = 1) AND (? = 0 OR r.kind <> 'proxy') ORDER BY r.name`).bind(user?.admin ?? 0, user?.name ?? null, Number(env.DEMO_MODE === "true"), Number(env.DEMO_MODE === "true"))
    .all<ProxyRepo & { bytes: number }>();
  const { results: groups } = await env.DB.prepare("SELECT repo, member FROM group_members ORDER BY position")
    .all<{ repo: string; member: string }>();
  const names = new Set(results.map(({ name }) => name));
  return results.map((repo) => {
    const common = {
      name: repo.name, kind: repo.kind, policy: repo.policy, public: Boolean(repo.public), bytes: repo.bytes,
      members: groups.filter(({ repo: group, member }) => group === repo.name && names.has(member))
        .map(({ member }) => member),
    };
    return user?.admin ? { ...repo, ...common } : common;
  });
}

export async function overview(env: Env, user: Token | null) {
  const repos = await repositories(env, user);
  const [recent, count, cap] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(`SELECT f.repo, f.artifact_path, f.version, f.uploader, f.uploaded_at, f.size FROM files f
      JOIN repos r ON r.name = f.repo WHERE (r.public = 1 OR ? = 1) AND f.version IS NOT NULL
      ORDER BY f.uploaded_at DESC LIMIT ?`).bind(user?.admin ?? 0, apiPageSize),
    env.DB.prepare(`SELECT COUNT(*) AS total FROM (SELECT v.repo, v.artifact_path FROM versions v
      JOIN repos r ON r.name = v.repo WHERE r.public = 1 OR ? = 1 GROUP BY v.repo, v.artifact_path)`).bind(user?.admin ?? 0),
    env.DB.prepare("SELECT value FROM settings WHERE name = 'storage_limit'"),
  ]);
  const used = user?.admin
    ? await env.COUNTERS.getByName("quota").storageUsed()
    : repos.filter(({ public: visible }) => visible).reduce((sum, repo) => sum + repo.bytes, 0);
  return Response.json({
    repos, recent: recent.results, artifacts: count.results[0]?.total ?? 0,
    used, cap: Number(cap.results[0]?.value ?? storageLimit), storageTotal: Boolean(user?.admin),
  });
}

export async function search(env: Env, user: Token | null, query: string) {
  if (query.length > 200) return new Response("Search is too long", { status: 400 });
  if (query.trim() === "") return Response.json({ results: [] });
  const value = query.trim().toLowerCase();
  const { results } = await env.DB.prepare(`SELECT v.repo, v.artifact_path, v.version FROM versions v
    JOIN repos r ON r.name = v.repo
    WHERE (r.public = 1 OR ? = 1 OR EXISTS (SELECT 1 FROM permissions p
      WHERE p.repo = v.repo AND p.token = ? AND (p.path_prefix = '' OR v.artifact_path = p.path_prefix
        OR substr(v.artifact_path, 1, length(p.path_prefix) + 1) = p.path_prefix || '/')))
      AND (instr(lower(replace(v.artifact_path, '/', '.')), ?) > 0 OR instr(lower(v.version), ?) > 0)
    ORDER BY v.deployed_at DESC, v.artifact_path LIMIT ?`)
    .bind(user?.admin ?? 0, user?.name ?? null, value, value, apiPageSize).all();
  return Response.json({ results });
}

export async function library(env: Env, user: Token | null, url: URL, route: string, target: Target) {
  const repo = await env.DB.prepare("SELECT * FROM repos WHERE name = ?").bind(target.repo).first<ProxyRepo>();
  if (!repo || (env.DEMO_MODE === "true" && repo.kind === "proxy")) return new Response("Repository not found", { status: 404 });
  const path = target.item.join("/");
  const allowed = repo.public || env.DEMO_MODE === "true" || (user && await permits(env, user, repo.name, path, false));
  if (!allowed) return new Response("Access denied", { status: user ? 403 : 401 });
  if (route === "browse") {
    const prefix = target.key + "/";
    const list = await env.STORAGE.list({
      prefix, delimiter: "/", limit: directoryPageSize, cursor: url.searchParams.get("cursor") || undefined,
    });
    return Response.json({
      folders: list.delimitedPrefixes.map((folder) => folder.slice(prefix.length, -1)).sort(),
      files: list.objects.map((file) => ({
        name: file.key.slice(prefix.length), size: file.size, uploaded: file.uploaded.getTime(),
      })),
      next: list.truncated ? list.cursor : null,
    });
  }

  if (route === "file") {
    const object = await env.STORAGE.head(target.key);
    if (!object) return new Response("File not found", { status: 404 });
    const sums: Record<string, string> = {};
    if (object.checksums.md5) sums.md5 = hex(object.checksums.md5);
    if (object.checksums.sha1) sums.sha1 = hex(object.checksums.sha1);
    await Promise.all(["sha1", "sha256", "sha512"].map(async (name) => {
      const checksum = await env.STORAGE.get(target.key + "." + name);
      if (checksum && checksum.size <= checksumTextLimit) sums[name] = (await checksum.text()).trim();
      else await checksum?.body.cancel();
    }));
    const row = await env.DB.prepare("SELECT uploader FROM files WHERE key = ?")
      .bind(target.key).first<{ uploader: string | null }>();
    return Response.json({
      key: object.key, at: object.uploaded.getTime(), size: object.size,
      uploader: row?.uploader ?? object.customMetadata?.uploader ?? null, checksums: sums,
    });
  }

  const { results } = await env.DB.prepare("SELECT version, deployed_at FROM versions WHERE repo = ? AND artifact_path = ?")
    .bind(target.repo, path).all<{ version: string; deployed_at: number }>();
  const versions = sortVersions(results).reverse();
  if (versions.length === 0) return new Response("Artifact not found", { status: 404 });
  return Response.json({
    stats: await statsFor(env, target.repo, path), admin: Boolean(user?.admin),
    repo: target.repo, artifact: path, versions, public: Boolean(repo.public), canManage: Boolean(user && await canManage(env, user, target.repo, path)),
  });
}

export function latestBadge(name: string, version: string, color = "ff2a2a") {
  const labelWidth = Math.max(44, name.length * 7 + 12);
  const valueWidth = Math.max(32, version.length * 7 + 12);
  const width = labelWidth + valueWidth;
  return new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${escapeMarkup(name + " " + version)}"><path fill="#454545" d="M0 0h${labelWidth}v20H0z"/><path fill="#${color}" d="M${labelWidth} 0h${valueWidth}v20h-${valueWidth}z"/><g fill="#fff" font-family="monospace" font-size="11" text-anchor="middle"><text x="${labelWidth / 2}" y="14">${escapeMarkup(name)}</text><text x="${labelWidth + valueWidth / 2}" y="14">${escapeMarkup(version)}</text></g></svg>`, {
    headers: { "Content-Type": "image/svg+xml", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": "public, max-age=60" },
  });
}

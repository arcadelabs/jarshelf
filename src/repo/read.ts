import { recordDownload } from "./statistics";
import { permits } from "../auth/token";
import type { Token } from "../auth/token";
import { groupMembersLimit, proxyFetchLimit } from "../config";
import { coordinates } from "../maven/path";
import { directory, download } from "./download";
import type { ProxyRepo } from "./proxy";

type Target = NonNullable<ReturnType<typeof import("../maven/path").repoPath>>;

export async function readRepository(
  request: Request, env: Env, ctx: ExecutionContext, repo: ProxyRepo, target: Target, token?: Token,
) {
  const url = new URL(request.url);
  if (target.item.length === 0 && !target.directory) {
    url.pathname += "/";
    return Response.redirect(url.href, 308);
  }
  if (repo.kind === "hosted" && target.directory) return directory(request, env, repo, target.key);
  if (target.directory) return new Response("Not found", { status: 404 });

  if (repo.kind === "group") {
    const { results } = await env.DB.prepare(`SELECT repos.* FROM group_members
      JOIN repos ON repos.name = group_members.member
      WHERE group_members.repo = ? AND repos.kind <> 'group' ORDER BY position LIMIT ?`)
      .bind(repo.name, groupMembersLimit).all<ProxyRepo>();

    let remaining = proxyFetchLimit;
    let error: 502 | 507 | undefined;
    for (const member of results) {
      if (env.DEMO_MODE === "true" && member.kind === "proxy") continue;
      if (env.DEMO_MODE !== "true" && !member.public && (!token || !await permits(env, token, member.name, target.item.join("/"), false))) continue;
      const key = member.name + "/" + target.item.join("/");
      if (member.kind === "proxy") {
        const filled = await env.COUNTERS.getByName("proxy-cache").proxy(member, target.item, remaining);
        remaining -= filled.used;
        if (filled.status !== 200) {
          if (filled.status !== 404) error = filled.status;
          continue;
        }
      }
      const result = await download(request, env, { ...member, public: member.public && repo.public },
        target.item, key);
      if (result.status !== 404) return recordDownload(request, result, env, ctx, member.name, target.item);
    }
    return resultError(error ?? 404);
  }

  if (repo.kind === "proxy") {
    const filled = await env.COUNTERS.getByName("proxy-cache").proxy(repo, target.item, proxyFetchLimit);
    if (filled.status !== 200) return resultError(filled.status);
    return recordDownload(request, await download(request, env, repo, target.item, target.key), env, ctx, repo.name, target.item);
  }

  const coords = coordinates(target.item);
  const cacheable = request.method === "GET" && repo.public && coords && !coords.snapshot && !coords.metadata &&
    url.hostname.includes(".") && !/^(?:\d+\.)|\.workers\.dev$/.test(url.hostname) &&
    !request.headers.has("Range") && !request.headers.has("If-None-Match");
  if (!cacheable) return recordDownload(request, await download(request, env, repo, target.item, target.key), env, ctx, repo.name, target.item);

  const uploaded = await env.DB.prepare("SELECT uploaded_at FROM files WHERE key = ?")
    .bind(target.key).first<number>("uploaded_at");
  if (uploaded === null) return download(request, env, repo, target.item, target.key);
  // Tie an edge entry to the indexed upload so a delete or a new upload takes effect in every PoP.
  const canonical = new Request(url.origin + "/" + target.key + "?uploaded=" + uploaded);
  const cached = await caches.default.match(canonical);
  if (cached) return recordDownload(request, cached, env, ctx, repo.name, target.item);
  const response = await download(request, env, repo, target.item, target.key);
  if (response.status === 200) ctx.waitUntil(caches.default.put(canonical, response.clone()));
  return recordDownload(request, response, env, ctx, repo.name, target.item);
}

function resultError(status: 404 | 502 | 507) {
  const message = status === 404 ? "Not found" :
    status === 507 ? "Proxy cache is full" : "Upstream file couldn't be verified";
  return new Response(message, { status, headers: { "Cache-Control": "no-store" } });
}

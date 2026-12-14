import { setup } from "./api/setup";
import { authenticate, permits } from "./auth/token";
import { project } from "./config";
import { checksumSuffix, coordinates, repoPath } from "./maven/path";
import { directory, download } from "./repo/download";
import type { Repo } from "./repo/download";
import { uploadSize } from "./repo/hosted";

export { ArtifactCoordinator } from "./repo/hosted";
export { Counters } from "./repo/counters";

async function health(request: Request, env: Env) {
  if (request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
  }

  const [d1, r2] = await Promise.allSettled([
    env.DB.prepare("SELECT name FROM repos LIMIT 1").all(),
    env.STORAGE.list({ limit: 1 }),
  ]);
  const database = d1.status === "fulfilled" && d1.value.success;
  const storage = r2.status === "fulfilled";
  return Response.json({
    version: project.version,
    d1: database ? "ok" : "error",
    r2: storage ? "ok" : "error",
  }, {
    status: database && storage ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}

async function maven(request: Request, env: Env, path: string, ctx: ExecutionContext) {
  const target = repoPath(path);
  if (!target) return new Response("Invalid repository path", { status: 400 });
  const reading = request.method === "GET" || request.method === "HEAD";
  const deleting = request.method === "DELETE";
  if (!reading && !deleting && request.method !== "PUT") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, PUT, DELETE" } });
  }
  if (!reading && (target.directory || target.item.length === 0)) {
    return new Response("Expected a file path", { status: 400 });
  }

  const repo = await env.DB.prepare("SELECT name, kind, policy, public FROM repos WHERE name = ?")
    .bind(target.repo).first<Repo>();
  if (!repo) return new Response("Repository not found", { status: 404 });
  const item = target.item.join("/");
  let actor: string | undefined;
  if (!reading || !repo.public || request.headers.has("Authorization")) {
    const token = await authenticate(request, env);
    if (token instanceof Response) return token;
    if (!await permits(env, token, repo.name, item, !reading)) {
      return new Response("Access denied", { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    actor = token.name;
  }

  if (reading) {
    if (target.directory || !item) return directory(request, env, repo, target.key);
    const url = new URL(request.url);
    const coords = coordinates(target.item);
    const cacheable = request.method === "GET" && repo.public && coords && !coords.snapshot && !coords.metadata &&
      url.hostname.includes(".") && !/^(?:\d+\.)|\.workers\.dev$/.test(url.hostname) &&
      !request.headers.has("Range") && !request.headers.has("If-None-Match");
    if (!cacheable) return download(request, env, repo, target.item, target.key);

    const canonical = new Request(url.origin + "/" + target.key);
    const cached = await caches.default.match(canonical);
    if (cached) return cached;
    const response = await download(request, env, repo, target.item, target.key);
    if (response.status === 200) ctx.waitUntil(caches.default.put(canonical, response.clone()));
    return response;
  }

  if (repo.kind !== "hosted") return new Response("Repository is read only", { status: 405 });
  const coords = coordinates(target.item);
  const metadata = target.item.at(-1)?.replace(checksumSuffix, "") === "maven-metadata.xml";
  if (!coords && !metadata) return new Response("Invalid Maven file name", { status: 400 });
  if (!deleting && coords && ((repo.policy === "snapshot" && !coords.snapshot) ||
    (repo.policy === "release" && coords.snapshot))) {
    return new Response("Version doesn't match the repository policy", { status: 400 });
  }

  const headers = new Headers({ "X-Jarshelf-Actor": actor! });
  if (!deleting) {
    const length = uploadSize(request);
    if (length instanceof Response) return length;
    headers.set("Content-Length", String(length));
  }

  const artifact = coords?.artifactPath ?? target.item.slice(0, -1).join("/");
  return env.ARTIFACTS.getByName(target.repo + "/" + artifact).fetch(
    new Request("http://jarshelf/" + target.key, { method: request.method, body: request.body, headers }),
  );
}

export default {
  async fetch(request, env, ctx) {
    // URL.pathname can normalize dot segments before the path validator sees them.
    const path = /^https?:\/\/[^/?#]+([^?#]*)/.exec(request.url)?.[1];
    if (!path) return new Response("Invalid path", { status: 400 });

    try {
      if (path === "/api/health") return await health(request, env);
      if (path === "/setup") return await setup(request, env);
      if (path === "/" || path.startsWith("/api/")) return new Response("Not found", { status: 404 });
      return await maven(request, env, path, ctx);
    } catch {
      return new Response("Repository request failed", { status: 500, headers: { "Cache-Control": "no-store" } });
    }
  },
} satisfies ExportedHandler<Env>;

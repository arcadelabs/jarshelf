import { hourly } from "./repo/cron";
import { demoHides, restPage } from "./repo/demo";
import { dashboardAPI } from "./api/dashboard";
import { serviceWorker, shell } from "./api/shell";
import { setup } from "./api/setup";
import { authenticate, canManage, optionalToken, permits } from "./auth/token";
import { dayMs, project, sandboxUploadLimit, uploadLimit } from "./config";
import { checksumSuffix, coordinates, repoPath } from "./maven/path";
import type { Token } from "./auth/token";
import type { ProxyRepo } from "./repo/proxy";
import { readRepository } from "./repo/read";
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
  const coords = reading ? undefined : coordinates(target.item);
  const metadata = target.item.at(-1)?.replace(checksumSuffix, "") === "maven-metadata.xml";
  if (!reading && !coords && !metadata) return new Response("Invalid Maven file name", { status: 400 });

  const repo = await env.DB.prepare("SELECT * FROM repos WHERE name = ?")
    .bind(target.repo).first<ProxyRepo>();
  if (!repo || demoHides(env, repo)) return new Response("Repository not found", { status: 404 });
  const item = target.item.join("/");
  let user: Token | undefined;
  if (reading && repo.public) {
    if (request.headers.has("Authorization")) user = await optionalToken(request, env, repo.name, item);
  } else {
    const token = await authenticate(request, env);
    if (token instanceof Response) return token;
    const allowed = deleting ? await canManage(env, token, repo.name, item)
      : await permits(env, token, repo.name, item, !reading);
    if (!allowed) {
      return new Response("Access denied", { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    user = token;
  }

  if (reading) return readRepository(request, env, ctx, repo, target, user);

  if (repo.kind !== "hosted") return new Response("Repository is read only", { status: 405 });
  if (!deleting && coords && ((repo.policy === "snapshot" && !coords.snapshot) ||
    (repo.policy === "release" && coords.snapshot))) {
    return new Response("Version doesn't match the repository policy", { status: 400 });
  }

  const headers = new Headers({ "X-Jarshelf-Actor": user!.name, "X-Jarshelf-Origin": new URL(request.url).origin });
  if (!deleting) {
    const length = uploadSize(request, env.DEMO_MODE === "true" && repo.name === "sandbox" ? sandboxUploadLimit : uploadLimit);
    if (length instanceof Response) return length;
    headers.set("Content-Length", String(length));
  }

  const artifact = coords?.artifactPath ?? target.item.slice(0, -1).join("/");
  const coordinator = env.DEMO_MODE === "true" && repo.name === "sandbox" ? "demo/sandbox" : target.repo + "/" + artifact;
  return env.ARTIFACTS.getByName(coordinator).fetch(
    new Request("http://jarshelf/" + target.key, { method: request.method, body: request.body, headers }),
  );
}

let demoRestingUntil = 0;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext, now = Date.now()) {
    // URL.pathname can normalize dot segments before the path validator sees them.
    const path = /^https?:\/\/[^/?#]+([^?#]*)/.exec(request.url)?.[1];
    if (!path) return new Response("Invalid path", { status: 400 });

    try {
      if (env.DEMO_MODE === "true") {
        if (now < demoRestingUntil) return await restPage(env, request, now);
        if (!await env.COUNTERS.getByName("demo-budget").countDemo(now)) {
          demoRestingUntil = Math.max(demoRestingUntil, now - now % dayMs + dayMs);
          return await restPage(env, request, now);
        }
        if (!await env.COUNTERS.getByName("demo-seed").seed(new URL(request.url).origin)) {
          return new Response("The demo isn't configured", { status: 503 });
        }
      }
      if (path === "/api/health") return await health(request, env);
      if (path === "/setup") return await setup(request, env);
      if (path === "/" && request.method === "GET") return await shell(request, env);
      if (path === "/sw.js" && request.method === "GET") return serviceWorker();
      if (path.startsWith("/assets/") || path.startsWith("/fonts/") || path === "/manifest.webmanifest") {
        return await env.ASSETS.fetch(request);
      }
      if (path.startsWith("/api/")) {
        const response = await dashboardAPI(request, env);
        const headers = new Headers(response.headers);
        headers.set("Cache-Control", path.startsWith("/api/badge/") ? "public, max-age=60" : "no-store");
        headers.set("X-Content-Type-Options", "nosniff");
        return new Response(response.body, { status: response.status, headers });
      }
      return await maven(request, env, path, ctx);
    } catch (error) {
      const id = crypto.randomUUID().slice(0, 8);
      const message = "Repository request failed (" + id + ")";
      console.error(message, error);
      return new Response(message, { status: 500, headers: { "Cache-Control": "no-store" } });
    }
  },
  scheduled(event, env, ctx) {
    ctx.waitUntil(hourly(env, event.scheduledTime));
  },
} satisfies ExportedHandler<Env>;

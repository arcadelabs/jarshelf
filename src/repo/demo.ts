import { hex, sha256 } from "../auth/token";
import { dayMs } from "../config";
import type { Repo } from "./download";

export function demoHides(env: Env, repo: Repo) {
  return env.DEMO_MODE === "true" && (!repo.public || repo.kind === "proxy");
}

type DemoEnv = Env & { DEMO_SANDBOX_TOKEN?: string };

export function demoToken(env: DemoEnv) {
  const secret = env.DEMO_SANDBOX_TOKEN;
  return env.DEMO_MODE === "true" && typeof secret === "string" && /^[\w-]{43}$/.test(secret)
    ? "sandbox:" + secret : null;
}

export async function restPage(env: Env, request: Request, now: number) {
  const file = await env.ASSETS.fetch(new URL("/assets/demo-resting.html", request.url).href);
  const headers = new Headers(file.headers);
  headers.delete("Location");
  headers.set("Cache-Control", "no-store");
  headers.set("Retry-After", String(Math.ceil((dayMs - now % dayMs) / 1000)));
  headers.set("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'");
  return new Response(request.method === "HEAD" ? null : file.body, { status: 429, headers });
}

export async function seedDemo(env: DemoEnv, origin: string) {
  const token = demoToken(env);
  if (!token) return false;
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO repos (name, kind, policy, public) VALUES ('sandbox', 'hosted', 'mixed', 1)"),
    env.DB.prepare(`INSERT INTO tokens (name, secret_hash, admin, created_at)
      VALUES ('sandbox', ?, 0, ?) ON CONFLICT(name) DO UPDATE SET secret_hash = excluded.secret_hash, admin = 0,
      revoked_at = NULL, expires_at = NULL`).bind(hex(await sha256(token.split(":")[1])), now),
    env.DB.prepare("DELETE FROM permissions WHERE token = 'sandbox'"),
    env.DB.prepare("INSERT INTO permissions VALUES ('sandbox', 'sandbox', '', 'write')"),
  ]);

  const path = "dev/jarshelf/demo/sample";
  const response = await env.ASSETS.fetch(new URL("/assets/demo/sample.jar", origin).href);
  if (!response.ok) throw new Error("Missing demo artifact");
  const jar = await response.arrayBuffer();
  const samples = [["releases", "1.0"], ["releases", "1.1"], ["snapshots", "2.0-SNAPSHOT"]];
  for (const [repo, version] of samples) {
    const stub = env.ARTIFACTS.getByName(repo + "/" + path);
    const pom = `<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>
<groupId>dev.jarshelf.demo</groupId><artifactId>sample</artifactId><version>${version}</version></project>`;
    const files: [string, ArrayBuffer | string, number][] = [
      ["pom", pom, new TextEncoder().encode(pom).length], ["jar", jar, jar.byteLength],
    ];
    for (const [extension, body, length] of files) {
      const result = await stub.fetch(new Request(`http://jarshelf/${repo}/${path}/${version}/sample-${version}.${extension}`, {
        method: "PUT", body, headers: { "X-Jarshelf-Actor": "demo-seed", "Content-Length": String(length) },
      }));
      if (result.status !== 201 && result.status !== 409) throw new Error("Couldn't seed demo artifact");
    }
  }
  await env.DB.prepare(`INSERT OR IGNORE INTO downloads VALUES ('releases', ?, '1.0', ?, 7),
    ('releases', ?, '1.1', ?, 12), ('snapshots', ?, '2.0-SNAPSHOT', ?, 3)`)
    .bind(path, Math.floor(now / dayMs) - 1, path, Math.floor(now / dayMs), path, Math.floor(now / dayMs)).run();
  return true;
}

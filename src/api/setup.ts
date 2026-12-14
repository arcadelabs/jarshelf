import { hex, loginFailure, loginLimit, randomToken, sha256 } from "../auth/token";
import { setupBodyLimit } from "../config";

function setupPage(content: string, status = 200) {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Set up Jarshelf</title><main><h1>Set up Jarshelf</h1>${content}</main></html>`, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}

export async function setup(request: Request, env: Env) {
  const initialized = await env.DB.prepare(
    "SELECT 1 FROM settings WHERE name = 'setup_complete' UNION ALL SELECT 1 FROM tokens WHERE admin = 1 LIMIT 1",
  ).first();
  if (initialized) return new Response("Not found", { status: 404 });
  if (request.method === "GET") {
    return setupPage('<form method="post"><label>Setup secret <input name="secret" type="password" required></label><button>Create admin token</button></form>');
  }
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
  }

  const blocked = await loginLimit(request, env);
  if (blocked) return blocked;
  if (!env.SETUP_SECRET) return new Response("Setup secret required", { status: 503 });
  if (!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded")) {
    return new Response("Expected a form", { status: 415 });
  }
  const length = Number(request.headers.get("Content-Length"));
  if (!length) return new Response("Content-Length required", { status: 411 });
  if (length > setupBodyLimit) return new Response("Setup form is too large", { status: 413 });
  const supplied = new URLSearchParams(await request.text()).get("secret") ?? "";
  const [actual, expected] = await Promise.all([sha256(supplied), sha256(env.SETUP_SECRET)]);
  if (!crypto.subtle.timingSafeEqual(actual, expected)) return loginFailure(request, env);

  const secret = randomToken();
  const hash = hex(await sha256(secret));
  const [inserted] = await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES ('setup_complete', '1')"),
    env.DB.prepare(`INSERT INTO tokens (name, secret_hash, admin, created_at)
      SELECT 'admin', ?, 1, ? WHERE changes() = 1`).bind(hash, Date.now()),
    env.DB.prepare(`INSERT INTO audit (at, action, actor, target)
      SELECT ?, 'token.created', 'admin', 'admin' WHERE changes() = 1`).bind(Date.now()),
  ]);
  if (!inserted.meta.changes) return new Response("Not found", { status: 404 });
  return setupPage(`<p>Copy this token now. You'll only see it once.</p><pre>admin:${secret}</pre>`, 201);
}

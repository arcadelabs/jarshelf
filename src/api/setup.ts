import { frame, htmlHeaders } from "./shell";
import { hex, loginFailure, loginLimit, randomToken, sha256 } from "../auth/token";
import { setupBodyLimit } from "../config";

function setupPage(content: string, status = 200) {
  return new Response(frame(`<main class="gate"><a class="logo" href="/">Jarshelf</a>
<h1 class="setup-title">Set up</h1>${content}<div class="stripe" aria-hidden="true"></div></main>`),
    { status, headers: htmlHeaders });
}

export async function setup(request: Request, env: Env) {
  const initialized = await env.DB.prepare(
    "SELECT 1 FROM settings WHERE name = 'setup_complete' UNION ALL SELECT 1 FROM tokens WHERE admin = 1 LIMIT 1",
  ).first();
  if (initialized) return new Response("Not found", { status: 404 });
  if (request.method === "GET") {
    return setupPage('<form method="post" class="form"><label class="fld"><span>Setup secret</span><input class="inp" name="secret" type="password" autocomplete="off" required></label><button class="bb solid">Create admin token</button></form>');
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
    env.DB.prepare(`INSERT OR IGNORE INTO repos (name, kind, policy, public)
      SELECT 'private', 'hosted', 'mixed', 0 WHERE changes() = 1 AND ? = 0`).bind(Number(env.DEMO_MODE === "true")),
  ]);
  if (!inserted.meta.changes) return new Response("Not found", { status: 404 });
  return setupPage(`<p class="lede">Copy this token now. You'll only see it once.</p><div class="raw tok"><pre>admin:${secret}</pre></div><a class="bb solid" href="/#/login">Sign in</a>`, 201);
}

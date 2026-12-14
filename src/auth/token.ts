import { audit } from "../audit";
import { project, tokenBytes, tokenTouchInterval } from "../config";

export type Token = {
  name: string;
  secret_hash: string;
  admin: number;
  expires_at: number | null;
  revoked_at: number | null;
  last_used_at: number | null;
};

export const tokenName = /^[A-Za-z0-9._-]{1,64}$/;

export async function sha256(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

export function hex(bytes: ArrayBuffer | Uint8Array) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(tokenBytes));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function challenge() {
  return new Response("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": `Basic realm="${project.name}"`, "Cache-Control": "no-store" },
  });
}

function limited(retry: number) {
  return new Response("Too many authentication failures", {
    status: 429,
    headers: { "Retry-After": String(retry), "Cache-Control": "no-store" },
  });
}

function ipCounter(request: Request, env: Env) {
  const ip = clientIP(request);
  return env.COUNTERS.getByName("auth:" + ip);
}

function clientIP(request: Request) {
  return request.headers.get("CF-Connecting-IP") ?? "local";
}

export async function loginLimit(request: Request, env: Env) {
  const retry = await ipCounter(request, env).retryAfter();
  if (retry > 0) return limited(retry);
}

export async function loginFailure(request: Request, env: Env) {
  const { sample, retry } = await ipCounter(request, env).failAuth();
  if (sample) await audit(env, "login.failure", undefined, clientIP(request)).run();
  return retry > 0 ? limited(retry) : challenge();
}

function credentials(header: string) {
  const separator = header.indexOf(" ");
  const scheme = header.slice(0, separator).toLowerCase();
  const payload = header.slice(separator + 1);
  if (separator === -1 || payload.length > 256) return;
  try {
    const pair = scheme === "basic" ? atob(payload) : scheme === "bearer" ? payload : "";
    const colon = pair.indexOf(":");
    if (colon < 1) return;
    const name = pair.slice(0, colon);
    const secret = pair.slice(colon + 1);
    if (tokenName.test(name) && /^[A-Za-z0-9_-]{43}$/.test(secret)) return { name, secret };
  } catch {
    return;
  }
}

async function verifiedToken(request: Request, env: Env) {
  const header = request.headers.get("Authorization");
  const login = header && credentials(header);
  if (!login) return;

  const token = await env.DB.prepare("SELECT * FROM tokens WHERE name = ?")
    .bind(login.name).first<Token>();
  const expected = Uint8Array.from(
    (token?.secret_hash ?? "0".repeat(tokenBytes * 2)).match(/../g) ?? [],
    (byte) => Number.parseInt(byte, 16),
  );
  const digest = await sha256(login.secret);
  const matches = crypto.subtle.timingSafeEqual(digest, expected);
  if (!matches || !token || token.revoked_at !== null ||
    (token.expires_at !== null && token.expires_at <= Date.now())) return;
  return token;
}

async function touchToken(env: Env, token: Token) {
  const now = Date.now();
  if (token.last_used_at === null || now - token.last_used_at >= tokenTouchInterval) {
    await env.DB.prepare(
      "UPDATE tokens SET last_used_at = ? WHERE name = ? AND (last_used_at IS NULL OR last_used_at <= ?)",
    ).bind(now, token.name, now - tokenTouchInterval).run();
  }
  return token;
}

export async function authenticate(request: Request, env: Env): Promise<Token | Response> {
  const blocked = await loginLimit(request, env);
  if (blocked) return blocked;
  if (!request.headers.get("Authorization")) return challenge();
  const token = await verifiedToken(request, env);
  return token ? touchToken(env, token) : loginFailure(request, env);
}

export async function optionalToken(request: Request, env: Env, repo: string, path: string) {
  const token = await verifiedToken(request, env);
  if (token && await permits(env, token, repo, path, false) && !await loginLimit(request, env)) {
    return touchToken(env, token);
  }
}

export async function permits(env: Env, token: Token, repo: string, path: string, write: boolean) {
  if (token.admin) return true;
  const { results } = await env.DB.prepare(
    "SELECT path_prefix, access FROM permissions WHERE token = ? AND repo = ?",
  ).bind(token.name, repo).all<{ path_prefix: string; access: string }>();
  return results.some(({ path_prefix: prefix, access }) =>
    (!write || access !== "read") && (!prefix || path === prefix || path.startsWith(prefix + "/")),
  );
}

export async function canManage(env: Env, user: Token, repo: string, path: string) {
  if (user.admin) return true;
  const { results } = await env.DB.prepare(`SELECT path_prefix FROM permissions
    WHERE token = ? AND repo = ? AND access = 'manage'`)
    .bind(user.name, repo).all<{ path_prefix: string }>();
  return results.some(({ path_prefix: prefix }) => !prefix || path === prefix || path.startsWith(prefix + "/"));
}

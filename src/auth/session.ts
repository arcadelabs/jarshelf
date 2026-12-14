import { audit } from "../audit";
import { apiBodyLimit, sessionAge } from "../config";
import { authenticate, challenge, randomToken } from "./token";
import type { Token } from "./token";

const cookieName = "__Host-jarshelf";
const encoder = new TextEncoder();

type Session = { user: string | null; csrf: string; expires: number };

async function signingKey(env: Env) {
  return crypto.subtle.importKey("raw", encoder.encode(env.SESSION_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decode(value: string) {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
}

export async function session(request: Request, env: Env): Promise<Session | null> {
  const cookie = request.headers.get("Cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  if (!env.SESSION_SECRET || !cookie || cookie.length > 1024) return null;
  const [value, signature, extra] = cookie.split(".");
  if (!signature || extra !== undefined) return null;

  try {
    if (!await crypto.subtle.verify("HMAC", await signingKey(env), decode(signature), encoder.encode(value))) return null;
    const data = JSON.parse(new TextDecoder().decode(decode(value))) as Session;
    return data.expires > Date.now() ? data : null;
  } catch {
    return null;
  }
}

export async function newSession(env: Env, user: string | null) {
  if (!env.SESSION_SECRET) throw new Error("Missing SESSION_SECRET");
  const data: Session = { user, csrf: randomToken(), expires: Date.now() + sessionAge };
  const value = encode(encoder.encode(JSON.stringify(data)));
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await signingKey(env), encoder.encode(value)));
  const cookie = `${cookieName}=${value}.${encode(signature)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${sessionAge / 1000}`;
  return { data, cookie };
}

export async function sessionUser(env: Env, data: Session | null) {
  if (!data?.user) return null;
  return env.DB.prepare(`SELECT * FROM tokens WHERE name = ? AND revoked_at IS NULL
    AND (expires_at IS NULL OR expires_at > ?)`).bind(data.user, Date.now()).first<Token>();
}

export function validWrite(request: Request, data: Session | null) {
  if (request.headers.get("Origin") !== new URL(request.url).origin || !data) return false;
  const supplied = request.headers.get("x-csrf");
  if (!supplied || !/^[A-Za-z0-9_-]{43}$/.test(supplied)) return false;
  return crypto.subtle.timingSafeEqual(encoder.encode(supplied), encoder.encode(data.csrf));
}

export async function jsonBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body || !request.headers.get("Content-Type")?.startsWith("application/json")) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > apiBodyLimit) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    const data: unknown = JSON.parse(text + decoder.decode());
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function login(request: Request, env: Env) {
  const data = await jsonBody(request);
  if (!data || typeof data.token !== "string" || data.token.length > 128) return challenge();
  const headers = new Headers(request.headers);
  headers.set("Authorization", "Bearer " + data.token);
  const token = await authenticate(new Request(request.url, { headers }), env);
  if (token instanceof Response) return token;
  if (!token.admin && !await env.DB.prepare(
    "SELECT 1 FROM permissions WHERE token = ? AND access = 'manage' LIMIT 1",
  ).bind(token.name).first()) {
    await audit(env, "login.denied", token.name).run();
    return new Response("Token needs manage access", { status: 403 });
  }
  const result = await newSession(env, token.name);
  await audit(env, "login.success", token.name).run();
  return Response.json({ name: token.name, admin: Boolean(token.admin) }, {
    headers: { "Set-Cookie": result.cookie },
  });
}

export async function logout(env: Env, token: Token) {
  await audit(env, "login.ended", token.name).run();
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` },
  });
}

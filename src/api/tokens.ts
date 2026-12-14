import { audit } from "../audit";
import { hex, randomToken, sha256, tokenName } from "../auth/token";
import type { Token } from "../auth/token";
import { groupMembersLimit } from "../config";
import { repoPath } from "../maven/path";

type Grant = { repo: string; path_prefix: string; access: "read" | "write" | "manage" };

async function grants(env: Env, value: unknown): Promise<Grant[] | undefined> {
  if (!Array.isArray(value) || value.length > groupMembersLimit * 3) return;
  const { results: repos } = await env.DB.prepare("SELECT name FROM repos").all<{ name: string }>();
  const names = new Set(repos.map(({ name }) => name));
  const result: Grant[] = [];
  for (const grant of value) {
    if (!grant || typeof grant.repo !== "string" || typeof grant.path_prefix !== "string" ||
      !["read", "write", "manage"].includes(grant.access)) return;

    const path = grant.path_prefix ? `/${grant.repo}/${grant.path_prefix}` : `/${grant.repo}`;
    const target = repoPath(path);
    if (!target || target.key !== path.slice(1) || target.directory ||
      !names.has(target.repo)) return;

    if (result.some((entry) => entry.repo === target.repo && entry.path_prefix === grant.path_prefix)) return;
    result.push({ repo: target.repo, path_prefix: grant.path_prefix, access: grant.access });
  }
  return result;
}

function insertGrant(env: Env, name: string, grant: Grant) {
  return env.DB.prepare("INSERT INTO permissions VALUES (?, ?, ?, ?)")
    .bind(name, grant.repo, grant.path_prefix, grant.access);
}

export async function listTokens(env: Env) {
  const [tokens, permissions] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(`SELECT name, admin, expires_at, revoked_at, last_used_at, created_at
      FROM tokens ORDER BY created_at DESC, name`),
    env.DB.prepare("SELECT * FROM permissions ORDER BY repo, path_prefix"),
  ]);
  return Response.json({
    tokens: tokens.results.map((token) => ({
      ...token, grants: permissions.results.filter((grant) => grant.token === token.name),
    })),
  });
}

export async function putToken(
  env: Env, actor: Token, data: Record<string, unknown>, creating: boolean,
) {
  const { name, expires_at: expires, admin } = data;
  if (typeof name !== "string" || !tokenName.test(name) ||
    (expires !== null && (typeof expires !== "number" || !Number.isSafeInteger(expires) || expires <= Date.now())) ||
    typeof admin !== "boolean") return new Response("Invalid token settings", { status: 400 });
  const permissions = await grants(env, data.grants);
  if (!permissions) return new Response("Invalid permissions", { status: 400 });
  const exists = await env.DB.prepare("SELECT * FROM tokens WHERE name = ?").bind(name).first<Token>();
  if (!creating && (!exists || exists.revoked_at !== null)) return new Response("Token not found", { status: 404 });
  if (creating && exists) return new Response("Token already exists", { status: 409 });
  if (!creating && name === actor.name && (!admin || expires !== null)) {
    return new Response("Keep your current admin token active", { status: 409 });
  }

  const statements = permissions.map((grant) => insertGrant(env, name, grant));
  const action = audit(env, creating ? "token.created" : "token.changed", actor.name, name);
  if (creating) {
    const secret = randomToken();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO tokens (name, secret_hash, admin, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
        .bind(name, hex(await sha256(secret)), Number(admin), Date.now(), expires ?? null),
      ...statements, action,
    ]);
    return Response.json({ token: name + ":" + secret }, { status: 201 });
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE tokens SET admin = ?, expires_at = ? WHERE name = ? AND revoked_at IS NULL")
      .bind(Number(admin), expires, name),
    env.DB.prepare("DELETE FROM permissions WHERE token = ?").bind(name),
    ...statements, action,
  ]);
  return new Response(null, { status: 204 });
}

export async function revokeToken(env: Env, actor: Token, data: Record<string, unknown>) {
  if (typeof data.name !== "string" || !tokenName.test(data.name)) return new Response("Invalid token", { status: 400 });
  if (data.name === actor.name) return new Response("Keep your current admin token active", { status: 409 });
  const [result] = await env.DB.batch([
    env.DB.prepare("UPDATE tokens SET revoked_at = ? WHERE name = ? AND revoked_at IS NULL").bind(Date.now(), data.name),
    env.DB.prepare(`INSERT INTO audit (at, action, actor, target)
      SELECT ?, 'token.revoked', ?, ? WHERE changes() = 1`).bind(Date.now(), actor.name, data.name),
  ]);
  return new Response(null, { status: result.meta.changes ? 204 : 404 });
}

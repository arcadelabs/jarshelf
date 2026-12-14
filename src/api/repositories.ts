import { audit } from "../audit";
import { groupMembersLimit, proxyCacheLimit } from "../config";
import { segment } from "../maven/path";
import { proxyURL } from "../repo/proxy";
import type { ProxyRepo } from "../repo/proxy";

export async function editRepository(env: Env, actor: string, data: Record<string, unknown>, creating: boolean) {
  const { name, kind, policy, public: visible } = data;
  if (typeof name !== "string" || !/^[a-z][a-z0-9-]{0,62}$/.test(name) ||
    ["api", "assets", "fonts", "setup", "sw", "sandbox"].includes(name) ||
    (kind !== "hosted" && kind !== "proxy" && kind !== "group") ||
    (policy !== "release" && policy !== "snapshot" && policy !== "mixed") ||
    typeof visible !== "boolean") return new Response("Invalid repository settings", { status: 400 });

  const prior = await env.DB.prepare("SELECT * FROM repos WHERE name = ?").bind(name).first<ProxyRepo>();
  if (creating && prior) return new Response("Repository already exists", { status: 409 });
  if (!creating && (!prior || kind !== prior.kind)) return new Response("Repository type can't change", { status: 409 });

  let url: string | null = null;
  let secret: string | null = null;
  let allow: string[] = [];
  let block: string[] = [];
  let metadataAge: number | null = null;
  let negativeAge: number | null = null;
  let cap: number | null = null;
  if (kind === "proxy") {
    const upstream = typeof data.upstream_url === "string" && proxyURL(data.upstream_url);
    if (!upstream) return new Response("Use an HTTPS upstream URL", { status: 400 });
    url = upstream.href.replace(/\/$/, "");
    const isGroups = (value: unknown): value is string[] => Array.isArray(value) &&
      value.every((group) => typeof group === "string" && group.split(".").every((part) => segment.test(part)));
    if (!isGroups(data.allow_groups) || !isGroups(data.block_groups)) {
      return new Response("Invalid group prefixes", { status: 400 });
    }
    allow = data.allow_groups;
    block = data.block_groups;
    if (data.upstream_secret !== null) {
      if (typeof data.upstream_secret !== "string" || !/^UPSTREAM_[A-Z0-9_]+$/.test(data.upstream_secret)) {
        return new Response("Enter the name of an UPSTREAM_ secret", { status: 400 });
      }
      secret = data.upstream_secret;
    }
    if (data.cache_limit !== null) {
      if (typeof data.cache_limit !== "number" || !Number.isSafeInteger(data.cache_limit) ||
        data.cache_limit <= 0 || data.cache_limit > proxyCacheLimit) {
        return new Response("Invalid proxy cache limit", { status: 400 });
      }
      cap = data.cache_limit;
    }
    const ttl = 86_400_000;
    const validAge = (age: unknown): age is number | null =>
      age === null || (typeof age === "number" && Number.isSafeInteger(age) && age >= 0 && age <= ttl);
    if (!validAge(data.metadata_ttl) || !validAge(data.negative_ttl)) {
      return new Response("Invalid proxy cache lifetime", { status: 400 });
    }
    metadataAge = data.metadata_ttl;
    negativeAge = data.negative_ttl;
  }

  let memberNames: string[] = [];
  if (kind === "group") {
    if (!Array.isArray(data.members) || data.members.length > groupMembersLimit) {
      return new Response("A group can have up to ten members", { status: 400 });
    }
    const { results } = await env.DB.prepare("SELECT name FROM repos WHERE kind <> 'group'")
      .all<{ name: string }>();
    const available = new Set(results.map((repo) => repo.name));
    if (!data.members.every((item) => typeof item === "string" && available.has(item)) ||
      data.members.length !== new Set(data.members).size) {
      return new Response("Choose distinct hosted or proxy members", { status: 400 });
    }
    memberNames = data.members;
  }

  const keep = data.keep_builds;
  const age = data.snapshot_age;
  if ((keep !== null && keep !== undefined && (typeof keep !== "number" || !Number.isSafeInteger(keep) || keep < 1 || keep > 100)) ||
    (age !== null && age !== undefined && (typeof age !== "number" || !Number.isSafeInteger(age) || age < 1 || age > 3650))) {
    return new Response("Invalid snapshot retention", { status: 400 });
  }
  const notify = data.notify === undefined ? (prior?.notify ?? 1) : Number(data.notify === true);
  const notifySnapshots = data.notify_snapshots === undefined ? (prior?.notify_snapshots ?? 0) : Number(data.notify_snapshots === true);
  const statements = [env.DB.prepare(`INSERT INTO repos
    (name, kind, policy, public, upstream_url, upstream_secret, allow_groups, block_groups, metadata_ttl, negative_ttl, cache_limit,
      keep_builds, snapshot_age, notify, notify_snapshots)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET policy = excluded.policy, public = excluded.public,
    upstream_url = excluded.upstream_url, upstream_secret = excluded.upstream_secret, allow_groups = excluded.allow_groups,
    block_groups = excluded.block_groups, metadata_ttl = excluded.metadata_ttl,
    negative_ttl = excluded.negative_ttl, cache_limit = excluded.cache_limit, keep_builds = excluded.keep_builds,
    snapshot_age = excluded.snapshot_age, notify = excluded.notify, notify_snapshots = excluded.notify_snapshots`)
    .bind(name, kind, policy, Number(visible), url, secret, JSON.stringify(allow), JSON.stringify(block),
      metadataAge, negativeAge, cap, keep ?? null, age ?? null, notify, notifySnapshots)];
  if (kind === "group") {
    statements.push(env.DB.prepare("DELETE FROM group_members WHERE repo = ?").bind(name));
    statements.push(...memberNames.map((member, index) =>
      env.DB.prepare("INSERT INTO group_members VALUES (?, ?, ?)").bind(name, member, index)));
  }
  statements.push(audit(env, creating ? "repo.created" : "repo.changed", actor, name));
  await env.DB.batch(statements);
  return new Response(null, { status: creating ? 201 : 204 });
}

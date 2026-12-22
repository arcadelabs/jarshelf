import { audit } from "../audit";
import { apiPageSize, project, proxyTimeout, snapshotBuilds, snapshotDays, storageLimit } from "../config";

async function latestVersion(env: Env) {
  if (env.DEMO_MODE === "true") return null;
  try {
    // Workers rejects redirect: "error" with a TypeError.
    const response = await fetch("https://registry.npmjs.org/jarshelf/latest", {
      redirect: "manual", signal: AbortSignal.timeout(2000), cf: { cacheTtl: 3600, cacheEverything: true },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const { version } = await response.json() as { version?: unknown };
    return typeof version === "string" && /^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

export async function getSettings(env: Env) {
  const [[settings, log], latest] = await Promise.all([
    env.DB.batch<Record<string, unknown>>([
      env.DB.prepare("SELECT name, value FROM settings WHERE name IN ('storage_limit', 'snapshot_builds', 'snapshot_days')"),
      env.DB.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT ?").bind(apiPageSize),
    ]),
    latestVersion(env),
  ]);
  return Response.json({
    settings: {
      storage_limit: String(storageLimit), snapshot_builds: String(snapshotBuilds), snapshot_days: String(snapshotDays),
      ...Object.fromEntries(settings.results.map(({ name, value }) => [name, value])),
    },
    audit: log.results,
    discord: Boolean(discordURL(env)),
    version: project.version,
    latest,
  });
}

export async function putSettings(env: Env, actor: string, data: Record<string, unknown>) {
  const values = [
    ["storage_limit", data.storage_limit, storageLimit],
    ["snapshot_builds", data.snapshot_builds, 100],
    ["snapshot_days", data.snapshot_days, 3650],
  ] as const;
  const changes = [];
  for (const [key, value, max] of values) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max) {
      return new Response("Invalid storage or retention limits", { status: 400 });
    }
    changes.push(env.DB.prepare(`INSERT INTO settings VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET value = excluded.value`).bind(key, String(value)));
  }
  await env.DB.batch([...changes, audit(env, "settings.changed", actor)]);
  return new Response(null, { status: 204 });
}

export function discordURL(env: Env) {
  const raw = (env as Env & { DISCORD_WEBHOOK_URL?: string }).DISCORD_WEBHOOK_URL;
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && url.hostname === "discord.com" &&
      /^\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(url.pathname) && !url.username && !url.password && !url.port) {
      return new URL(url.origin + url.pathname);
    }
  } catch {
    return;
  }
}

export async function testDiscord(env: Env, actor: string) {
  const url = discordURL(env);
  if (!url || env.DEMO_MODE === "true") return new Response("Discord webhook isn't configured", { status: 409 });
  let status = 0;
  try {
    const response = await fetch(url.href, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(proxyTimeout),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Jarshelf webhook test", allowed_mentions: { parse: [] } }),
    });
    status = response.status;
    await response.body?.cancel();
  } catch (error) {
    console.error("Discord test failed", error instanceof Error ? error.name : "Error");
  }
  const sent = status >= 200 && status < 300;
  await audit(env, sent ? "discord.test" : "discord.failed", actor).run();
  if (sent) return new Response(null, { status: 204 });
  const reason = !status ? "Couldn't reach Discord"
    : status === 401 || status === 404 ? "Discord doesn't know this webhook. Create a new one and update DISCORD_WEBHOOK_URL"
    : `Discord returned HTTP ${status}`;
  return new Response(reason, { status: 502 });
}

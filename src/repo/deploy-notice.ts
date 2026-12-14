import { audit } from "../audit";
import { hex } from "../auth/token";
import { notifyWait, proxyTimeout } from "../config";
import { discordURL } from "../api/settings";
import { checksumSuffix, coordinates } from "../maven/path";
import { proxyURL } from "./proxy";

type Notice = {
  id: string; repo: string; artifact: string; version: string; actor: string;
  size: number; due: number; origin: string;
};

type HookEnv = Env & { OUTBOUND_WEBHOOK_URL?: string; OUTBOUND_WEBHOOK_SECRET?: string };

function post(url: string, body: string, extra: Record<string, string> = {}) {
  return fetch(url, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(proxyTimeout),
    headers: { "Content-Type": "application/json", ...extra }, body,
  });
}

async function send(url: string, body: string, extra: Record<string, string>) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await post(url, body, extra);
      await response.body?.cancel();
      if (response.ok) return true;
    } catch {
      continue;
    }
  }
  return false;
}

export async function sendDiscord(url: string, body: string) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await post(url, body).catch(() => undefined);
    if (!response) continue;
    await response.body?.cancel().catch(() => undefined);
    if (response.ok) return true;
    const retry = response.headers.get("Retry-After");
    if (attempt !== 0 || response.status !== 429 || !retry) break;
    const delay = /^\d+(?:\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
    if (!Number.isFinite(delay) || delay > notifyWait) break;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  }
  return false;
}

export async function notifyLater(
  env: HookEnv, storage: DurableObjectStorage, repo: string, item: string[], actor: string, size: number, origin: string, now = Date.now(),
) {
  if (env.DEMO_MODE === "true" || !discordURL(env) && !(env.OUTBOUND_WEBHOOK_URL && env.OUTBOUND_WEBHOOK_SECRET)) return;
  const coords = coordinates(item);
  if (!coords || coords.metadata || checksumSuffix.test(item.at(-1)!)) return;
  const name = coords.artifactPath.split("/").at(-1)!;
  const file = item.at(-1)!;
  const prefix = name + "-" + coords.version;
  const allowed = /^(jar|war|ear|aar|zip)$/;
  const main = file.startsWith(prefix + ".") && allowed.test(file.slice(prefix.length + 1)) ||
    coords.snapshot && file.startsWith(prefix.slice(0, -8)) &&
    /^\d{8}\.\d{6}-\d+\.(?:jar|war|ear|aar|zip)$/.test(file.slice(prefix.length - 8));
  if (!main) return;
  const settings = await env.DB.prepare("SELECT notify, notify_snapshots FROM repos WHERE name = ? AND kind = 'hosted'")
    .bind(repo).first<{ notify: number; notify_snapshots: number }>();
  if (!settings?.notify || (coords.snapshot && !settings.notify_snapshots)) return;
  const key = "notice:" + coords.version;
  if (await storage.get(key)) return;
  const due = now + notifyWait;
  await storage.put<Notice>(key, {
    id: crypto.randomUUID(), repo, artifact: coords.artifactPath, version: coords.version, actor, size, due, origin,
  });
  const alarm = await storage.getAlarm();
  if (alarm === null || alarm > due) await storage.setAlarm(due);
}

export async function deliverNotices(env: HookEnv, storage: DurableObjectStorage, now: number) {
  const entries = await storage.list<Notice | "sent">({ prefix: "notice:" });
  let next = Infinity;
  for (const [key, event] of entries) {
    if (event === "sent") continue;
    if (event.due > now) {
      next = Math.min(next, event.due);
      continue;
    }

    if (env.DEMO_MODE === "true") {
      await storage.delete(key);
      continue;
    }
    const group = event.artifact.split("/");
    const artifactId = group.pop()!;
    const gav = `${group.join(".")}:${artifactId}:${event.version}`;
    const link = event.origin + "/#/artifact/" +
      [event.repo, ...event.artifact.split("/")].map(encodeURIComponent).join("/");
    const payload = { event: "deploy", ...event, gav, url: link };
    const discord = discordURL(env);
    if (discord) {
      const ok = await sendDiscord(discord.href, JSON.stringify({
        allowed_mentions: { parse: [] },
        embeds: [{ title: gav, url: link, fields: [
          { name: "Repository", value: event.repo },
          { name: "Uploader", value: event.actor },
          { name: "Size", value: String(event.size) + " bytes" },
          { name: "Gradle", value: `implementation("${gav}")` },
        ] }],
      }));
      await audit(env, ok ? "discord.sent" : "discord.failed", event.actor, gav).run();
    }

    const hook = env.OUTBOUND_WEBHOOK_URL && proxyURL(env.OUTBOUND_WEBHOOK_URL);
    if (hook && env.OUTBOUND_WEBHOOK_SECRET) {
      const encoder = new TextEncoder();
      const body = JSON.stringify(payload);
      const token = await crypto.subtle.importKey("raw", encoder.encode(env.OUTBOUND_WEBHOOK_SECRET),
        { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const signature = hex(await crypto.subtle.sign("HMAC", token, encoder.encode(body)));
      const ok = await send(hook.href, body, { "X-Jarshelf-Signature": "sha256=" + signature, "X-Jarshelf-Event": event.id });
      await audit(env, ok ? "webhook.sent" : "webhook.failed", event.actor, gav).run();
    }
    await storage.put(key, "sent");
  }
  if (Number.isFinite(next)) await storage.setAlarm(next);
}

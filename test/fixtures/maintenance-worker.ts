import worker from "../../src/worker";
import { ArtifactCoordinator as Coordinator, Counters as LiveCounters } from "../../src/worker";
import { deliverNotices, notifyLater } from "../../src/repo/deploy-notice";
import { hourly } from "../../src/repo/cron";
import { testDiscord } from "../../src/api/settings";
import { dayMs, demoDailyRequests } from "../../src/config";

export class Counters extends LiveCounters {
  demoCapAt(time: number) {
    const day = Math.floor(time / dayMs);
    this.demoRequestsToday(time);
    this.ctx.storage.sql.exec("INSERT INTO daily VALUES (?, ?)", day, demoDailyRequests - 1);
    return [this.countDemo(time), this.countDemo(time), this.countDemo(time + 1), this.demoRequestsToday(time + 1)];
  }
}

export class ArtifactCoordinator extends Coordinator {
  constructor(ctx: DurableObjectState, env: Env) {
    let fail = true;
    super(ctx, { ...env, STORAGE: new Proxy(env.STORAGE, {
      get(bucket, name) {
        if (name === "put") return (key: string, body: string, options: R2PutOptions) => {
          if (fail && key === "releases/dev/jarshelf/repair/maven-metadata.xml") {
            fail = false;
            throw new Error("Injected metadata write failure");
          }
          return bucket.put(key, body, options);
        };
        const value = Reflect.get(bucket, name);
        return typeof value === "function" ? value.bind(bucket) : value;
      },
    }) });
  }

  async discordFailure(origin: string) {
    const env = { ...this.env, OUTBOUND_WEBHOOK_URL: undefined };
    const start = Date.UTC(2030, 0, 1);
    const item = ["dev", "jarshelf", "rejected", "9.0", "rejected-9.0.jar"];
    const { storage } = this.ctx;
    await notifyLater(env, storage, "releases", item, "fixture", 7, origin, start);
    await notifyLater(env, storage, "releases", item, "fixture", 7, origin, start + 10_000);
    const actions = () => env.DB.prepare("SELECT action FROM audit WHERE target = ? ORDER BY id")
      .bind("dev.jarshelf:rejected:9.0").all<{ action: string }>();
    await deliverNotices(env, storage, start + 29_999);
    const before = await actions();
    await deliverNotices(env, storage, start + 30_000);
    await deliverNotices(env, storage, start + 60_000);
    return { before: before.results, after: (await actions()).results };
  }
}

const original = globalThis.fetch;
globalThis.fetch = (async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "discord.com") {
    new Request(url, init); // workerd rejects fetch options it doesn't support here
    if (url.pathname.endsWith("/gone")) return new Response(null, { status: 404 });
    const event = JSON.parse(String(init?.body));
    if (event.content === "Jarshelf webhook test") return new Response(null, { status: 204 });
    return new Response(null, { status: event.embeds?.[0]?.title === "dev.jarshelf:widget:1.0" ? 204 : 400 });
  }
  if (url.hostname === "webhook.example.com") {
    const secret = new TextEncoder().encode("fixture-signing-key");
    const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const body = new TextEncoder().encode(String(init?.body));
    const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const headers = new Headers(init?.headers);
    const valid = headers.get("X-Jarshelf-Signature") === "sha256=" + hex && Boolean(headers.get("X-Jarshelf-Event"));
    return new Response(null, { status: valid ? 204 : 400 });
  }
  return original(input, init);
}) as typeof fetch;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/releases/dev/jarshelf/many")) {
      let queries = 0;
      const DB = { prepare(sql: string) { queries++; return env.DB.prepare(sql); } } as D1Database;
      const response = await worker.fetch(request, { ...env, DB }, ctx);
      response.headers.set("X-Fixture-Queries", String(queries));
      return response;
    }
    if (url.pathname === "/fixture-private") {
      const names = await env.DB.prepare("SELECT name FROM repos WHERE public = 0").all();
      await env.DB.batch([
        env.DB.prepare("INSERT OR IGNORE INTO repos (name, kind, policy, public) VALUES ('private', 'hosted', 'mixed', 0)"),
        env.DB.prepare("INSERT INTO group_members VALUES ('public', 'private', 3)"),
        env.DB.prepare("INSERT INTO versions VALUES ('private', 'dev/jarshelf/hidden', '1.0', 0)"),
      ]);
      await env.STORAGE.put("private/dev/jarshelf/hidden/1.0/hidden-1.0.jar", "private fixture");
      return Response.json(names.results);
    }
    if (url.pathname === "/fixture-hourly") {
      await hourly(env, Date.now());
      const remaining = await env.DB.prepare("SELECT COUNT(*) AS count FROM metadata_rebuilds").first("count");
      return Response.json({ remaining });
    }
    if (url.pathname === "/fixture-discord-failure") {
      const stub = env.ARTIFACTS.getByName("releases/dev/jarshelf/rejected") as DurableObjectStub<ArtifactCoordinator>;
      return Response.json(await stub.discordFailure(url.origin));
    }
    if (url.pathname === "/fixture-discord-test") {
      const hook = url.searchParams.get("hook") ?? "fixture";
      return testDiscord({ ...env, DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/123/" + hook } as Env, "fixture");
    }
    if (url.pathname === "/fixture-flush") {
      await env.COUNTERS.getByName("downloads").flushDownloads();
      await env.ARTIFACTS.getByName("releases/dev/jarshelf/widget").flushNotices(Date.now() + 60_000);
      const { results } = await env.DB.prepare("SELECT action, COUNT(*) AS count FROM audit WHERE action LIKE '%.sent' GROUP BY action").all();
      return Response.json(results);
    }
    if (url.pathname === "/fixture-retain") {
      const stub = env.ARTIFACTS.getByName("snapshots/dev/jarshelf/widget");
      const futureDays = Number(url.searchParams.get("future") ?? 1);
      await stub.retain("snapshots", "dev/jarshelf/widget", "2.0-SNAPSHOT", 1, 90, Date.now() + futureDays * 86_400_000);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/fixture-real-cap") {
      const counter = env.COUNTERS.getByName("fixture-real-cap") as DurableObjectStub<Counters>;
      return Response.json(await counter.demoCapAt(Date.UTC(2030, 0, 2) - 1));
    }
    if (url.pathname === "/fixture-auth-window") {
      const counter = env.COUNTERS.getByName("fixture-auth-window");
      const start = Date.UTC(2030, 0, 1);
      const blockedAt = start + 599_000;
      const failures = [];
      for (let i = 0; i < 21; i++) failures.push((await counter.failAuth(i < 19 ? start : blockedAt)).retry);
      return Response.json({ failures, before: await counter.retryAfter(blockedAt + 899_999),
        after: await counter.retryAfter(blockedAt + 900_000), next: await counter.failAuth(blockedAt + 900_000) });
    }
    if (url.pathname === "/fixture-limit") {
      const limit = url.searchParams.get("bytes");
      if (limit === null) await env.DB.prepare("DELETE FROM settings WHERE name = 'storage_limit'").run();
      else await env.DB.prepare("INSERT OR REPLACE INTO settings VALUES ('storage_limit', ?)").bind(limit).run();
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/fixture-rest-cycle") {
      const midnight = Date.UTC(2030, 0, 2);
      const calls: string[] = [];
      const COUNTERS = { getByName(name: string) {
        calls.push(name);
        return { countDemo: async (now: number) => now >= midnight, seed: async () => true };
      } } as unknown as Env["COUNTERS"];
      const DB = { prepare(sql: string) { calls.push("D1"); return env.DB.prepare(sql); } } as D1Database;
      const statuses = [];
      for (const now of [midnight - 2000, midnight - 1000, midnight]) {
        const response = await worker.fetch(new Request(url.origin + "/api/health"), { ...env, COUNTERS, DB }, ctx, now);
        await response.body?.cancel();
        statuses.push({ status: response.status, calls: calls.splice(0) });
      }
      return Response.json(statuses);
    }
    if (url.pathname === "/fixture-cap") {
      const blockedCounters = { getByName: () => ({ countDemo: async () => false }) } as unknown as Env["COUNTERS"];
      return worker.fetch(new Request(url.origin + "/"), { ...env, COUNTERS: blockedCounters }, ctx);
    }
    if (url.pathname === "/fixture-wipe") {
      await env.ARTIFACTS.getByName("demo/sandbox").wipeSandbox();
      return new Response(null, { status: 204 });
    }
    return worker.fetch(request, env, ctx);
  },
};

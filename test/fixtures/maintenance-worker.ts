import worker from "../../src/worker";
export { ArtifactCoordinator, Counters } from "../../src/worker";

const original = globalThis.fetch;
globalThis.fetch = (async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "discord.com") {
    const event = JSON.parse(String(init?.body));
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

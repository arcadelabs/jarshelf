import worker from "../../src/worker";
export { ArtifactCoordinator, Counters } from "../../src/worker";

const counts = new Map<string, number>();
const original = globalThis.fetch;
const encoder = new TextEncoder();

globalThis.fetch = (async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname !== "fixture.example.com") return original(input, init);
  const bytes = encoder.encode(url.pathname.startsWith("/changed/") ? "proxy next data" : "proxy test data");
  counts.set(url.pathname, (counts.get(url.pathname) ?? 0) + 1);

  if (url.pathname.includes("/blocked/")) {
    throw new Error("Blocked group must never reach the upstream");
  }
  if (/^(\/changed)?\/dev\/fallback\//.test(url.pathname)) return new Response(null, { status: 404 });
  if (url.pathname.includes("/missing/")) {
    return new Response(null, { status: counts.get(url.pathname) === 1 ? 404 : 500 });
  }
  if (url.pathname.endsWith(".sha1")) {
    const checksum = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));
    return new Response(Array.from(checksum, (byte) => byte.toString(16).padStart(2, "0")).join(""));
  }
  const body = url.pathname.includes("/truncated/") ? bytes.slice(0, -2) :
    url.pathname.includes("/corrupt/") ? new Uint8Array(bytes.length) : bytes;
  return new Response(body, { headers: { "Content-Length": String(bytes.length) } });
}) as typeof fetch;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (new URL(request.url).pathname === "/fixture-switch") {
      return env.DB.prepare("UPDATE repos SET upstream_url = 'https://fixture.example.com/changed' WHERE name = 'central'")
        .run().then(() => new Response(null, { status: 204 }));
    }
    if (request.url.includes("/fixture-cached?")) {
      const key = new URL(request.url).searchParams.get("key");
      return env.STORAGE.head(key!).then((object) => Response.json({ cached: object !== null }));
    }
    const names: string[] = [];
    const COUNTERS = { getByName(name: string) {
      names.push(name);
      return env.COUNTERS.getByName(name);
    } } as Env["COUNTERS"];
    const response = await worker.fetch(request, { ...env, COUNTERS }, ctx);
    const headers = new Headers(response.headers);
    headers.set("X-Fixture-Proxy-Shards", names.filter((name) => name.startsWith("proxy-cache")).join(","));
    return new Response(response.body, { status: response.status, headers });
  },
};

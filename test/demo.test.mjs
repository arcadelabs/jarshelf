import { afterAll, beforeAll, expect, test } from "vitest";
import { localWorker } from "../scripts/local-worker.mjs";

let worker;
let token;
const path = "/sandbox/dev/jarshelf/fixture/1.0/fixture-1.0.jar";
const secret = "x".repeat(43);

beforeAll(async () => {
  worker = await localWorker({
    entrypoint: "test/fixtures/maintenance-worker.ts", environment: "demo",
    variables: { DEMO_SANDBOX_TOKEN: secret },
  });
  const response = await fetch(worker.url + "/api/demo");
  expect(response.status, await response.clone().text()).toBe(200);
  token = (await response.json()).token;
}, 50_000);
afterAll(async () => { await worker?.close(); });

const get = (path, options) => fetch(worker.url + path, options);
const upload = (path, body) => get(path, { method: "PUT", headers: { Authorization: "Bearer " + token }, body });

test("demo seeds artifacts, disables the proxy, and scopes public writes to the sandbox", async () => {
  expect(token).toBe("sandbox:" + secret);
  expect((await get("/releases/dev/jarshelf/demo/sample/1.0/sample-1.0.jar")).status).toBe(200);
  expect((await get("/central/dev/example/sample/1.0/sample-1.0.jar")).status).toBe(404);
  expect((await upload(path.replace("/sandbox/", "/releases/"), "fixture")).status).toBe(403);
  expect((await upload(path, Buffer.alloc(6_000_000))).status).toBe(413);
  expect((await upload(path, "fixture")).status).toBe(201);
  expect((await get("/api/maven/rebuild", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: '{"repo":"releases"}',
  })).status).toBe(403);
  expect((await get("/fixture-wipe")).status).toBe(204);
  expect((await get(path)).status).toBe(404);
});

test("demo leaves private repos unseeded and hides any existing ones", async () => {
  expect(await (await get("/fixture-private")).json()).toEqual([]);
  const path = "/dev/jarshelf/hidden/1.0/hidden-1.0.jar";
  for (const url of ["/private" + path, "/public" + path, "/api/browse?repo=private",
    "/api/maven/latest/version/private/dev/jarshelf/hidden"]) {
    expect((await get(url)).status, url).toBe(404);
  }
  const { repos } = await (await get("/api/repositories")).json();
  expect(repos.some(({ name }) => name === "private")).toBe(false);
  expect(await (await get("/api/search?q=hidden")).json()).toEqual({ results: [] });
});

test("Overview reports today's demo allowance and requests counted so far", async () => {
  const before = (await (await get("/api/overview")).json()).requestBudget;
  const after = (await (await get("/api/overview")).json()).requestBudget;
  expect(before.cap).toBe(15_000);
  expect(before.used).toBeGreaterThan(0);
  expect(after.used).toBe(before.used + 1);
});

test("the real Counters daily cap resets at UTC midnight", async () => {
  expect(await (await get("/fixture-real-cap")).json()).toEqual([true, false, true, 1]);
});

test("demo responds with the static resting page when its counter denies a request", async () => {
  const response = await get("/fixture-cap");
  expect(response.status).toBe(429);
  expect(response.headers.get("content-type")).toContain("text/html");
  expect(response.headers.has("location")).toBe(false);
  expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(await response.text()).toContain("Demo resting");
});

test("a resting isolate skips D1 and the Durable Objects until UTC midnight", async () => {
  expect(await (await get("/fixture-rest-cycle")).json()).toEqual([
    { status: 429, calls: ["demo-budget"] },
    { status: 429, calls: [] },
    { status: 200, calls: ["demo-budget", "demo-seed", "D1"] },
  ]);
});

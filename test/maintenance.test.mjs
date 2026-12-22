import { afterAll, beforeAll, expect, test } from "vitest";
import { localWorker } from "../scripts/local-worker.mjs";

let worker;
let auth;
const artifact = "dev/jarshelf/widget";

beforeAll(async () => {
  worker = await localWorker({
    entrypoint: "test/fixtures/maintenance-worker.ts",
    seed: `WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM numbers WHERE n < 60)
      INSERT INTO versions SELECT 'releases', 'dev/jarshelf/many', '1.' || n, n FROM numbers;
      INSERT INTO files VALUES ('releases/dev/jarshelf/many/1.1/many-1.1.jar', 'releases', 'dev/jarshelf/many', '1.1', 1, 1, NULL);`,
    variables: {
      DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/123/fixture",
      OUTBOUND_WEBHOOK_URL: "https://webhook.example.com/deploy",
      OUTBOUND_WEBHOOK_SECRET: "fixture-signing-key",
    },
  });
  const setup = await fetch(worker.url + "/setup", {
    method: "POST", body: new URLSearchParams({ secret: "local-tests-fake-setup-secret" }),
  });
  auth = "Bearer " + (await setup.text()).match(/<pre>(admin:[\w-]{43})<\/pre>/)[1];
}, 50_000);
afterAll(async () => { await worker?.close(); });

const get = (path, options) => fetch(worker.url + path, options);
const put = (path, body) => get(path, { method: "PUT", headers: { Authorization: auth }, body });

test("latest endpoints, SVG badge, signed webhook and download counts use published coordinates", async () => {
  const path = `/releases/${artifact}/1.0/widget-1.0.jar`;
  expect((await put(path, "artifact")).status).toBe(201);
  expect((await put(`/releases/${artifact}/1.0/widget-1.0-sources.jar`, "source")).status).toBe(201);
  expect(await (await get(path)).text()).toBe("artifact");

  const version = await get("/api/maven/latest/version/releases/" + artifact + "?filter=1.&type=release");
  expect(await version.json()).toEqual({ version: "1.0", snapshot: false });
  const details = await get("/api/maven/latest/details/releases/" + artifact);
  expect(await details.json()).toEqual({ type: "FILE", name: "widget-1.0.jar" });
  const file = await get("/api/maven/latest/file/releases/" + artifact, { redirect: "manual" });
  expect(file.headers.get("location")).toBe(worker.url + path);
  const badge = await get("/api/badge/latest/releases/" + artifact + "?name=build&color=blue");
  expect(badge.headers.get("content-type")).toBe("image/svg+xml");
  expect(await badge.text()).toContain('aria-label="build 1.0"');

  for (let i = 0; i < 2; i++) {
    const flush = await get("/fixture-flush");
    expect(await flush.json()).toEqual([
      { action: "discord.sent", count: 1 }, { action: "webhook.sent", count: 1 },
    ]);
  }
  const body = await (await get("/api/artifact?repo=releases&path=" + artifact)).json();
  expect(body.stats.totals["1.0"]).toBe(1);
  expect(body.stats.daily).toHaveLength(30);
}, 10_000);

test("retention keeps the newest timestamped build and its indexed version", async () => {
  const base = `/snapshots/${artifact}/2.0-SNAPSHOT/widget-2.0-20261214.073200-`;
  for (const build of [1, 2, 3]) {
    expect((await put(base + build + ".jar", String(build))).status).toBe(201);
  }
  expect((await get("/fixture-retain")).status).toBe(204);
  expect((await get(base + "1.jar")).status).toBe(404);
  expect((await get(base + "2.jar")).status).toBe(404);
  expect(await (await get(base + "3.jar")).text()).toBe("3");
  const metadata = `/snapshots/${artifact}/maven-metadata.xml`;
  expect(await (await get(metadata)).text()).toContain("<version>2.0-SNAPSHOT</version>");
  expect((await get("/fixture-retain?future=91")).status).toBe(204);
  expect((await get(base + "3.jar")).status).toBe(404);
  expect((await get(metadata)).status).toBe(404);
}, 8000);

test("the hourly run repairs metadata after a committed upload", async () => {
  const base = "/releases/dev/jarshelf/repair/";
  const key = base + "1.0/repair-1.0.jar";
  const failed = await put(key, "artifact");
  expect(failed.status).toBe(500);
  expect(await failed.text()).toMatch(/^Repository request failed \([a-f0-9]{8}\)$/);
  expect(await (await get(key)).text()).toBe("artifact");
  expect((await get(base + "maven-metadata.xml")).status).toBe(404);

  expect(await (await get("/fixture-hourly")).json()).toEqual({ remaining: 0 });
  expect(await (await get(base + "maven-metadata.xml")).text()).toContain("<release>1.0</release>");
});

test("latest details checks 60 versions in one query after repo lookup", async () => {
  const response = await get("/api/maven/latest/details/releases/dev/jarshelf/many");
  expect(response.status).toBe(200);
  expect(response.headers.get("x-fixture-queries")).toBe("2");
  expect(await response.json()).toEqual({ type: "FILE", name: "many-1.1.jar" });
});

test("Discord waits 30 seconds and audits one failure for the deploy", async () => {
  expect(await (await get("/fixture-discord-failure")).json()).toEqual({
    before: [], after: [{ action: "discord.failed" }],
  });
});

test("the Discord test message goes out and a deleted webhook says so", async () => {
  expect((await get("/fixture-discord-test")).status).toBe(204);
  const gone = await get("/fixture-discord-test?hook=gone");
  expect(gone.status).toBe(502);
  expect(await gone.text()).toContain("Discord doesn't know this webhook");
});

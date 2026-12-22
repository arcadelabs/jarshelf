import { afterAll, beforeAll, expect, test } from "vitest";
import { localWorker } from "../scripts/local-worker.mjs";

let worker;
beforeAll(async () => {
  worker = await localWorker({
    entrypoint: "test/fixtures/proxy-worker.ts",
    seed: `UPDATE repos SET upstream_url = 'https://fixture.example.com', block_groups = '["dev.blocked"]', cache_limit = 30 WHERE name = 'central';
      INSERT INTO repos (name, kind, policy, public, upstream_url) VALUES ('second', 'proxy', 'mixed', 1, 'https://fixture.example.com/second');
      INSERT INTO group_members (repo, member, position) VALUES ('public', 'second', 3);`,
  });
}, 50_000);
afterAll(async () => { await worker?.close(); });

const get = (path) => fetch(worker.url + path);

test("group serves the first verified proxy hit and remembers it", async () => {
  const path = "/dev/fixture/sample/1.0/sample-1.0.jar";
  const hit = await get("/public" + path);
  expect(hit.status).toBe(200);
  expect(await hit.text()).toBe("proxy test data");
  const state = await get("/fixture-cached?key=central" + path);
  expect(await state.json()).toEqual({ cached: true });
  const cached = await get("/central" + path);
  expect(await cached.text()).toBe("proxy test data");
});

test("a proxy miss leaves enough budget to verify a hit from the next member", async () => {
  const path = "/dev/fallback/sample/1.0/sample-1.0.jar";
  const hit = await get("/public" + path);
  expect(hit.status).toBe(200);
  expect(await hit.text()).toBe("proxy test data");
});

test("an incomplete or corrupted upstream body never enters the cache", async () => {
  for (const fixture of ["truncated", "corrupt"]) {
    const path = `/dev/${fixture}/sample/1.0/sample-1.0.jar`;
    expect((await get("/central" + path)).status).toBe(502);
    const state = await get("/fixture-cached?key=central" + path);
    expect(await state.json()).toEqual({ cached: false });
  }
});

test("a blocked group returns 404 without calling the upstream", async () => {
  const path = "/dev/blocked/sample/1.0/sample-1.0.jar";
  expect((await get("/central" + path)).status).toBe(404);
  const state = await get("/fixture-cached?key=central" + path);
  expect(await state.json()).toEqual({ cached: false });
});

test("a confirmed upstream 404 is negative cached", async () => {
  for (let i = 0; i < 2; i++) {
    expect((await get("/central/dev/missing/sample/1.0/sample-1.0.jar")).status).toBe(404);
  }
});


test("proxy cache evicts older entries when its share fills", async () => {
  for (const name of ["zeta", "zulu"]) {
    const path = `/central/dev/fixture/${name}/1.0/${name}-1.0.jar`;
    expect((await get(path)).status).toBe(200);
  }
  const state = await get("/fixture-cached?key=central/dev/fixture/sample/1.0/sample-1.0.jar");
  expect(await state.json()).toEqual({ cached: false });
});


test("changing a proxy upstream expires its old files and misses", async () => {
  const path = "/central/dev/fixture/switch/1.0/switch-1.0.jar";
  expect(await (await get(path)).text()).toBe("proxy test data");
  expect((await get("/fixture-switch")).status).toBe(204);
  expect(await (await get(path)).text()).toBe("proxy next data");
});

test("group proxy members fill through separate repo shards", async () => {
  const hit = await get("/public/dev/fallback/shards/1.0/shards-1.0.jar");
  expect(hit.status).toBe(200);
  expect(hit.headers.get("x-fixture-proxy-shards")).toBe("proxy-cache:central,proxy-cache:second");
});

test("a cached version folder names its artifact", async () => {
  const folder = "dev/fixture/sample/2.0";
  await (await get(`/second/${folder}/sample-2.0.pom`)).text();
  const artifact = async (path) => (await (await get("/api/browse?repo=second&path=" + path)).json()).artifact;
  expect(await artifact(folder)).toEqual({ path: "dev/fixture/sample", version: "2.0" });
  expect(await artifact("dev/fixture/sample")).toBe(null);
});

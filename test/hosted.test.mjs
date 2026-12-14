import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { localWorker } from "../scripts/local-worker.mjs";

let worker;
let authorization;
const file = "/releases/dev/example/widget/1.0/widget-1.0.jar";

function request(path, method = "GET", body, headers = {}) {
  return fetch(worker.url + path, {
    method,
    body,
    headers: { ...(authorization && method !== "GET" && { Authorization: authorization }), ...headers },
  });
}

beforeAll(async () => {
  const hash = createHash("sha256").update("w".repeat(43)).digest("hex");
  worker = await localWorker({ seed: `
    INSERT INTO tokens (name, secret_hash, admin, created_at) VALUES ('writer', '${hash}', 0, 0), ('manager', '${hash}', 0, 0), ('expired', '${hash}', 0, 0);
    UPDATE tokens SET expires_at = 1 WHERE name = 'expired';
    INSERT INTO permissions VALUES ('writer', 'releases', '', 'write'), ('manager', 'releases', 'dev/example/delete', 'manage');` });
  const create = () => request("/setup", "POST", new URLSearchParams({ secret: "local-tests-fake-setup-secret" }));
  const responses = await Promise.all([create(), create()]);
  expect(responses.map((response) => response.status).sort()).toEqual([201, 404]);
  const created = responses.find((response) => response.status === 201);
  const login = (await created.text()).match(/<pre>(admin:[\w-]{43})<\/pre>/)[1];
  authorization = "Basic " + Buffer.from(login).toString("base64");
}, 35_000);

afterAll(async () => { await worker?.close(); });

test("private reads and anonymous writes send the Maven challenge", async () => {
  for (const response of [
    await request(file.replace("/releases/", "/private/")),
    await request(file, "PUT", "data", { Authorization: "" }),
  ]) {
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe('Basic realm="jarshelf"');
  }
  expect((await request("/setup")).status).toBe(404);
});

test("serves hosted Maven files, ranges, checksums, listings and metadata", async () => {
  const payload = "fixture";
  const upload = await request(file, "PUT", payload);
  expect(upload.status).toBe(201);
  const duplicate = await request(file, "PUT", "different bytes");
  expect(duplicate.status).toBe(409);

  const original = await request(file);
  expect(original.status).toBe(200);
  expect(original.headers.get("content-disposition")).toBe("attachment");
  expect(await original.text()).toBe(payload);

  const head = await request(file, "HEAD");
  expect(head.headers.get("content-length")).toBe("7");
  expect(await head.text()).toBe("");
  const fresh = await request(file, "GET", undefined, { "If-None-Match": original.headers.get("etag") });
  expect(fresh.status).toBe(304);
  const range = await request(file, "GET", undefined, { Range: "bytes=1-3" });
  expect(range.status).toBe(206);
  expect(range.headers.get("content-range")).toBe("bytes 1-3/7");
  expect(await range.text()).toBe("ixt");

  const md5 = createHash("md5").update(payload).digest("hex");
  expect(await (await request(file + ".md5")).text()).toBe(md5);
  expect((await request(file + ".md5", "PUT", md5)).status).toBe(201);
  expect(await (await request(file + ".md5")).text()).toBe(md5);

  const folder = file.slice(0, file.lastIndexOf("/") + 1);
  const index = await request(folder + "?format=json");
  expect((await index.json()).files.map(({ name }) => name)).toEqual(["widget-1.0.jar", "widget-1.0.jar.md5"]);

  const metadata = "/releases/dev/example/widget/maven-metadata.xml";
  expect(await (await request(metadata)).text()).toContain("<release>1.0</release>");
  expect((await request(metadata, "PUT", "<metadata/>")).status).toBe(201);
  expect(await (await request(metadata)).text()).toContain("<release>1.0</release>");
});

test("rejects a checksum mismatch and clears the file and metadata entry", async () => {
  const key = "/releases/dev/example/checksum/1.0/checksum-1.0.jar";
  expect((await request(key, "PUT", "known fixture")).status).toBe(201);
  expect((await request(key + ".md5", "PUT", "0".repeat(32))).status).toBe(400);
  expect((await request(key)).status).toBe(404);
  expect((await request(key + ".md5")).status).toBe(404);
  expect((await request("/releases/dev/example/checksum/maven-metadata.xml")).status).toBe(404);
}, 8000);

test("rebuilds snapshot metadata and its checksums from two timestamped uploads", async () => {
  const snapshot = "/snapshots/dev/example/widget/2.0-SNAPSHOT/";
  const key = snapshot + "maven-metadata.xml";
  for (const build of [1, 2]) {
    const value = `2.0-20261214.103000-${build}`;
    expect((await request(snapshot + "widget-" + value + ".jar", "PUT", "jar")).status).toBe(201);
    expect((await request(key, "PUT", "<metadata>client</metadata>")).status).toBe(201);
    expect((await request(key + ".md5", "PUT", "0".repeat(32))).status).toBe(201);
    const generated = await (await request(key)).text();
    expect(generated).toContain(`<buildNumber>${build}</buildNumber>`);
    expect(generated).toContain(`<value>${value}</value>`);
    expect(generated).not.toContain("client");
    expect(await (await request(key + ".md5")).text()).toBe(createHash("md5").update(generated).digest("hex"));
  }
}, 8000);

test("invalid paths fail before repository lookup", async () => {
  const badPaths = [
    "/releases//sample", "/releases/%00/sample", "/releases/%25/sample",
    "/releases/%C3%A9/sample", "/releases/" + "a".repeat(256),
  ];
  for (const path of badPaths) expect((await request(path)).status, path).toBe(400);
  expect((await request("/releases/dev/example/", "PUT", "fixture")).status).toBe(400);
});

test("Maven DELETE needs a manage grant", async () => {
  const key = "/releases/dev/example/delete/1.0/delete-1.0.jar";
  const login = (name) => ({ Authorization: "Bearer " + name + ":" + "w".repeat(43) });
  expect((await request(key, "PUT", "fixture", login("writer"))).status).toBe(201);
  expect((await request(key, "DELETE", undefined, login("writer"))).status).toBe(403);
  expect((await request(key, "DELETE", undefined, login("manager"))).status).toBe(204);
});

test("public GET and HEAD ignore bad credentials without adding auth failures", async () => {
  const key = "/releases/dev/example/anonymous/1.0/anonymous-1.0.jar";
  expect((await request(key, "PUT", "fixture")).status).toBe(201);
  for (let i = 0; i < 21; i++) {
    const bad = ["fake:invalid", "expired:" + "w".repeat(43), "manager:" + "w".repeat(43)][i % 3];
    const response = await request(key, i % 2 ? "HEAD" : "GET", undefined, { Authorization: "Bearer " + bad });
    expect(response.status).toBe(200);
    await response.body?.cancel();
  }
  const bad = { Authorization: "Bearer fake:invalid" };
  expect((await request(key, "PUT", "fixture", bad)).status).toBe(401);
  expect((await request(key.replace("/releases/", "/private/"), "GET", undefined, bad)).status).toBe(401);
});

test.each([16, 2_000_001])("rejects a bad SHA1 on a %i-byte upload and accepts the retry", async (size) => {
  const key = `/releases/dev/example/sha1/1.${size}/sha1-1.${size}.jar`;
  const bytes = Buffer.alloc(size, 42);
  const sha1 = createHash("sha1").update(bytes).digest("hex");
  expect((await request(key, "PUT", bytes)).status).toBe(201);
  expect((await request(key + ".sha1", "PUT", "0".repeat(40))).status).toBe(400);
  expect((await request(key + ".sha1", "PUT", sha1)).status).toBe(201);
  expect(await (await request(key + ".sha1")).text()).toBe(sha1);
}, 10_000);

test("checks a SHA1 sidecar uploaded before the jar", async () => {
  const key = "/releases/dev/example/early/1.0/early-1.0.jar";
  const bytes = "fixture";
  expect((await request(key + ".sha1", "PUT", "0".repeat(40))).status).toBe(201);
  expect((await request(key, "PUT", bytes)).status).toBe(400);
  const sha1 = createHash("sha1").update(bytes).digest("hex");
  expect((await request(key + ".sha1", "PUT", sha1)).status).toBe(201);
  expect((await request(key, "PUT", bytes)).status).toBe(201);
});

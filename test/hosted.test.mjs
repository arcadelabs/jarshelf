import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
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
  worker = await localWorker({ entrypoint: "test/fixtures/maintenance-worker.ts", seed: `
    INSERT INTO repos (name, kind, policy, public) VALUES ('private', 'hosted', 'mixed', 0);
    INSERT INTO tokens (name, secret_hash, admin, created_at) VALUES ('writer', '${hash}', 0, 0), ('manager', '${hash}', 0, 0), ('expired', '${hash}', 0, 0), ('revoked', '${hash}', 0, 0),
      ('private-reader', '${hash}', 0, 0), ('private-writer', '${hash}', 0, 0), ('private-manager', '${hash}', 0, 0);
    UPDATE tokens SET expires_at = 1 WHERE name = 'expired';
    UPDATE tokens SET revoked_at = 1 WHERE name = 'revoked';
    INSERT INTO permissions VALUES ('writer', 'releases', '', 'write'), ('manager', 'releases', 'dev/example/delete', 'manage'),
      ('private-reader', 'private', '', 'read'), ('private-writer', 'private', 'dev/example/matrix', 'write'),
      ('private-manager', 'private', 'dev/example/matrix/1.0', 'manage'),
      ('expired', 'private', '', 'manage'), ('revoked', 'private', '', 'manage');` });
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
  expect((await request("/private/invalid.jar", "PUT", "fixture", { Authorization: "" })).status).toBe(400);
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

function rawStatus(path, options = {}, body) {
  return new Promise((resolve, reject) => {
    const call = httpRequest(worker.url, { path, ...options }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    call.once("error", reject);
    call.end(body);
  });
}

test("raw HTTP paths reject traversal, separators, nulls and double encoding", async () => {
  const suffix = "/private/dev/example/boundary/1.0/boundary-1.0.jar";
  expect((await request(suffix, "PUT", "isolated")).status).toBe(201);
  // The local HTTP runtime removes dot segments before the Worker sees the path.
  for (const part of ["..", "%2e%2e", "%2E%2e"]) {
    expect(await rawStatus("/releases/" + part + suffix), part).toBe(401);
  }
  for (const part of ["%2f", "%2F", "%5c", "%5C", "%00", "%252e%252e", "%252f"]) {
    expect([400, 404], part).toContain(await rawStatus("/releases/" + part + suffix));
  }
});

test("uploads require a length, honor the storage guard and allow just one concurrent release write", async () => {
  const key = "/releases/dev/example/guards/1.0/guards-1.0.jar";
  expect(await rawStatus(key, { method: "PUT", headers: {
    Authorization: authorization, "Transfer-Encoding": "chunked",
  } }, "fixture")).toBe(411);

  await request("/fixture-limit?bytes=0");
  try {
    expect((await request(key, "PUT", "fixture")).status).toBe(507);
  } finally {
    await request("/fixture-limit");
  }

  const uploads = await Promise.all([request(key, "PUT", "first"), request(key, "PUT", "second")]);
  expect(uploads.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(await (await request(key)).text()).toBe(uploads[0].status === 201 ? "first" : "second");
});

test("private repo and path grants enforce read, write and manage", async () => {
  const base = "/private/dev/example/matrix/";
  const key = base + "1.0/matrix-1.0.jar";
  const sibling = base + "2.0/matrix-2.0.jar";
  const outside = "/private/dev/example/other/1.0/other-1.0.jar";
  const login = (name) => ({ Authorization: "Bearer " + name + ":" + "w".repeat(43) });
  for (const path of [key, sibling, outside]) expect((await request(path, "PUT", "fixture")).status).toBe(201);
  const probes = [
    ["private-reader", "GET", outside, 200], ["private-reader", "PUT", key, 403], ["private-reader", "DELETE", key, 403],
    ["private-writer", "GET", key, 200], ["private-writer", "GET", outside, 403], ["private-writer", "DELETE", key, 403],
    ["private-manager", "GET", key, 200], ["private-manager", "DELETE", sibling, 403],
    ["expired", "GET", key, 401], ["revoked", "GET", key, 401], ["writer", "GET", key, 403],
    ["private-writer", "PUT", base + "3.0/matrix-3.0.jar", 201],
    ["private-manager", "PUT", base + "1.0/matrix-1.0.pom", 201], ["private-manager", "DELETE", key, 204],
  ];
  for (const [name, method, path, status] of probes) {
    const response = await request(path, method, method === "PUT" ? "fixture" : undefined, login(name));
    expect(response.status, name + " " + method + " " + path).toBe(status);
    await response.body?.cancel();
  }
}, 12_000);

test("cache, CORS, nosniff and content-type headers match Maven file visibility", async () => {
  const release = "/releases/dev/example/headers/1.0/headers-1.0";
  const snapshot = "/snapshots/dev/example/headers/2.0-SNAPSHOT/headers-2.0-SNAPSHOT.jar";
  const privateFile = release.replace("/releases/", "/private/") + ".jar";
  const immutable = "public, max-age=31536000, immutable";
  const mutable = "public, max-age=60";
  const cases = [
    [release + ".html", immutable, "application/octet-stream", "attachment"],
    [release + ".pom", immutable, "text/xml; charset=utf-8", null],
    [release + ".module", immutable, "application/json", null],
    [release + ".asc", immutable, "text/plain; charset=utf-8", null],
    [snapshot, mutable, "application/octet-stream", "attachment"],
    [privateFile, "private, no-store", "application/octet-stream", "attachment"],
  ];
  for (const [key] of cases) {
    expect((await request(key, "PUT", "fixture", { "Content-Type": "text/html" })).status).toBe(201);
  }
  cases.push(["/releases/dev/example/headers/maven-metadata.xml", mutable, "text/xml; charset=utf-8", null]);
  for (const [key, cache, type, disposition] of cases) {
    const response = await request(key, "GET", undefined, key === privateFile ? { Authorization: authorization } : {});
    expect(response.status, key).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(cache);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(key === privateFile ? null : "*");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Content-Type")).toBe(type);
    expect(response.headers.get("Content-Disposition")).toBe(disposition);
    await response.body?.cancel();
  }
}, 10_000);

test("20 failures in ten minutes block the 21st for 15 minutes", async () => {
  const response = await request("/fixture-auth-window");
  const { failures, before, after, next } = await response.json();
  expect(failures).toEqual([...Array(19).fill(0), 900, 900]);
  expect(before).toBe(1);
  expect(after).toBe(0);
  expect(next).toEqual({ sample: true, retry: 0 });
});

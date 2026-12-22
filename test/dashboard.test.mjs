import { afterAll, beforeAll, expect, test } from "vitest";
import { localWorker } from "../scripts/local-worker.mjs";

let worker;
let admin;
let cookie;
let csrf;

async function current() {
  const shell = await fetch(worker.url, { headers: cookie ? { Cookie: cookie } : {} });
  expect(shell.status).toBe(200);
  const content = await shell.text();
  csrf = content.match(/<meta name="csrf" content="([^"]+)"/)?.[1];
  expect(csrf).toHaveLength(43);
  return { shell, content };
}

async function post(path, data, proof = csrf, origin = worker.url) {
  const response = await fetch(worker.url + "/api/" + path, {
    method: "POST",
    headers: {
      Cookie: cookie, "Content-Type": "application/json", "x-csrf": proof, Origin: origin,
    },
    body: JSON.stringify(data),
  });
  return response;
}

beforeAll(async () => {
  worker = await localWorker();
  const setup = await fetch(worker.url + "/setup", {
    method: "POST", body: new URLSearchParams({ secret: "local-tests-fake-setup-secret" }),
  });
  expect(setup.status).toBe(201);
  const data = await setup.text();
  admin = data.match(/<pre>(admin:[\w-]{43})<\/pre>/)?.[1];
  expect(admin).toBeTruthy();
}, 50_000);

afterAll(async () => { await worker?.close(); });

test("dashboard serves local assets and requires a signed session and CSRF for writes", async () => {
  const { shell, content } = await current();
  expect(shell.headers.get("content-security-policy")).toContain("default-src 'self'");
  const header = shell.headers.get("set-cookie");
  expect(header).toMatch(/HttpOnly; Secure; SameSite=Strict/);
  cookie = header.split(";")[0];
  expect(content).toContain("/assets/app.js?v=");
  expect((await fetch(worker.url + "/assets/app.js")).status).toBe(200);
  expect((await fetch(worker.url + "/fonts/archivo.woff2")).status).toBe(200);
  expect((await post("login", { token: admin }, "invalid")).status).toBe(403);
  expect((await post("login", { token: admin }, csrf, "https://foreign.example")).status).toBe(403);
  const signedIn = await post("login", { token: admin });
  expect(signedIn.status, await signedIn.clone().text()).toBe(200);
  cookie = signedIn.headers.get("set-cookie").split(";")[0];
  await current();
  const session = await fetch(worker.url + "/api/session", { headers: { Cookie: cookie } });
  expect(await session.json()).toEqual({ name: "admin", admin: true });
  const unsigned = await fetch(worker.url + "/api/tokens", { headers: { Cookie: cookie + "bogus" } });
  expect(unsigned.status).toBe(401);
});

test("an admin can create and revoke scoped tokens and edit repo settings", async () => {
  const create = await post("tokens/create", {
    name: "publisher", admin: false, expires_at: null,
    grants: [{ repo: "releases", path_prefix: "dev/jarshelf", access: "write" }],
  });
  expect(create.status, await create.clone().text()).toBe(201);
  const { token } = await create.json();
  const denied = await fetch(worker.url + "/releases/io/other/sample/1.0/sample-1.0.pom", {
    method: "PUT", headers: { Authorization: "Bearer " + token }, body: "fixture",
  });
  expect(denied.status).toBe(403);
  const deployed = await fetch(worker.url + "/releases/dev/jarshelf/sample/1.0/sample-1.0.pom", {
    method: "PUT", headers: { Authorization: "Bearer " + token }, body: "fixture",
  });
  expect(deployed.status).toBe(201);
  const newer = await fetch(worker.url + "/releases/dev/jarshelf/sample/1.10/sample-1.10.pom", {
    method: "PUT", headers: { Authorization: "Bearer " + token }, body: "fixture",
  });
  expect(newer.status).toBe(201);
  const folder = async (path) => (await (await fetch(worker.url + "/api/browse?repo=releases&path=" + path)).json()).artifact;
  expect(await folder("")).toBe(null);
  expect(await folder("dev/jarshelf")).toBe(null);
  expect(await folder("dev/jarshelf/sample")).toEqual({ path: "dev/jarshelf/sample", version: "1.10" });
  expect(await folder("dev/jarshelf/sample/1.0")).toEqual({ path: "dev/jarshelf/sample", version: "1.0" });
  expect((await post("version/delete", { repo: "releases", artifact: "dev/jarshelf/sample", version: "1.10" })).status).toBe(204);
  const listed = await fetch(worker.url + "/api/tokens", { headers: { Cookie: cookie } });
  expect(await listed.text()).not.toContain(token);
  expect((await post("tokens/revoke", { name: "publisher" })).status).toBe(204);
  const updated = await post("repositories/create", { name: "test-repo", kind: "hosted", policy: "mixed", public: false });
  expect(updated.status).toBe(201);
  const search = await fetch(worker.url + "/api/search?q=jarshelf");
  expect((await search.json()).results[0].version).toBe("1.0");
  const deleted = await post("version/delete", { repo: "releases", artifact: "dev/jarshelf/sample", version: "1.0" });
  expect(deleted.status).toBe(204);
  expect((await fetch(worker.url + "/releases/dev/jarshelf/sample/maven-metadata.xml")).status).toBe(404);
}, 8000);

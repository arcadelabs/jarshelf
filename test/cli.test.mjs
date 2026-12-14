import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { localWorker } from "../scripts/local-worker.mjs";

let worker;
let token;
let folder;
const exec = promisify(execFile);

beforeAll(async () => {
  worker = await localWorker();
  const setup = await fetch(worker.url + "/setup", {
    method: "POST", body: new URLSearchParams({ secret: "local-tests-fake-setup-secret" }),
  });
  token = (await setup.text()).match(/<pre>(admin:[\w-]{43})<\/pre>/)[1];
  await mkdir(".wrangler", { recursive: true });
  folder = await mkdtemp(resolve(".wrangler", "cli-"));
}, 35_000);

afterAll(async () => {
  await worker?.close();
  if (folder) await rm(folder, { recursive: true, force: true });
});

function run(...args) {
  return exec(process.execPath, ["bin/jarshelf.mjs", ...args], {
    env: { ...process.env, JARSHELF_TOKEN: token },
  });
}

test("the CLI imports a local Maven tree, stores its checksum and skips existing files", async () => {
  const data = "local fixture";
  const md5 = createHash("md5").update(data).digest("hex");
  const dir = resolve(folder, "dev/jarshelf/local/1");
  await mkdir(dir, { recursive: true });
  await writeFile(resolve(dir, "local-1.jar"), data);
  await writeFile(resolve(dir, "local-1.jar.md5"), md5);

  const args = ["import", "--from", folder, "--to", worker.url + "/releases"];
  expect((await run(...args)).stdout).toContain("Imported 2. Skipped 0");
  expect((await run(...args)).stdout).toContain("Imported 0. Skipped 2");
  const checksum = await fetch(worker.url + "/releases/dev/jarshelf/local/1/local-1.jar.md5");
  expect(await checksum.text()).toBe(md5);
  expect(checksum.headers.get("x-jarshelf-checksum")).toBeNull();
  const rebuilt = await run("rebuild", "--to", worker.url, "--repo", "releases", "--artifact", "dev/jarshelf/local");
  expect(rebuilt.stdout).toContain("Rebuilt metadata for 1 artifacts");
}, 10_000);

test("the CLI imports from Reposilite listings in Maven version order", async () => {
  const visited = [];
  const listing = {
    "old": ["dev"], "old/dev": ["jarshelf"], "old/dev/jarshelf": ["remote"],
    "old/dev/jarshelf/remote": ["10", "2", "1"],
  };
  const source = createServer((request, response) => {
    if (request.url.startsWith("/api/maven/details/")) {
      const path = request.url.slice("/api/maven/details/".length);
      const files = listing[path]?.map((name) => ({ name, type: "DIRECTORY" })) ??
        [{ name: `remote-${path.split("/").at(-1)}.jar`, type: "FILE" }];
      response.setHeader("Content-Type", "application/json");
      return response.end(JSON.stringify({ files, type: "DIRECTORY" }));
    }
    visited.push(request.url.split("/").at(-1));
    response.setHeader("Content-Length", 7);
    response.end("fixture");
  });
  source.listen(0, "127.0.0.1");
  await once(source, "listening");
  try {
    const url = `http://127.0.0.1:${source.address().port}/old`;
    const output = await run("import", "--from", url, "--to", worker.url + "/releases");
    expect(output.stdout).toContain("Imported 3.");
    expect(visited).toEqual(["remote-1.jar", "remote-2.jar", "remote-10.jar"]);
    const latest = await fetch(worker.url + "/api/maven/latest/version/releases/dev/jarshelf/remote");
    expect(await latest.json()).toEqual({ version: "10", snapshot: false });
  } finally {
    source.close();
    await once(source, "close");
  }
}, 12_000);

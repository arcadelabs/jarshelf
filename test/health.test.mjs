import { afterAll, beforeAll, expect, test } from "vitest";
import { localWorker } from "../scripts/local-worker.mjs";
import { project } from "../src/config";

let worker;
beforeAll(async () => { worker = await localWorker(); }, 35_000);
afterAll(async () => { await worker?.close(); });

test("health reports both local bindings after migrations", async () => {
  const response = await fetch(worker.url + "/api/health");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ version: project.version, d1: "ok", r2: "ok" });
});

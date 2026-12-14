import { expect, test } from "vitest";
import { repoPath } from "../src/maven/path";
import type { ProxyRepo } from "../src/repo/proxy";
import { readRepository } from "../src/repo/read";

test("a group reserves two upstream fetches for each of two proxy members", async () => {
  const target = repoPath("/public/dev/example/widget/1.0/widget-1.0.jar")!;
  const bytes = "verified jar";
  const budget: number[] = [];
  const members = [{ name: "first", kind: "proxy", public: 1 }, { name: "second", kind: "proxy", public: 1 }];

  const env = {
    DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: members }) }) }) },
    COUNTERS: { getByName: () => ({
      proxy: async (repo: ProxyRepo, _item: string[], fetches: number) => {
        budget.push(fetches);
        if (repo.name === "first") return { status: 404, used: 1 };
        return { status: fetches === 2 ? 200 : 502, used: 2 };
      },
      download: async () => {},
    }) },
    STORAGE: { get: async () => ({
      httpEtag: '"fixture"', uploaded: new Date(0), size: bytes.length, body: new Response(bytes).body,
    }) },
  } as unknown as Env;
  const ctx = { waitUntil() {} } as unknown as ExecutionContext;
  const repo = { name: "public", kind: "group", public: 1 } as ProxyRepo;
  const hit = await readRepository(new Request("https://fixture.example/public/" + target.item.join("/")), env, ctx, repo, target);
  expect(hit.status).toBe(200);
  expect(await hit.text()).toBe(bytes);
  expect(budget).toEqual([2, 2]);
});

import { afterEach, expect, test, vi } from "vitest";
import { version } from "../package.json";
import { getSettings } from "../src/api/settings";

afterEach(() => vi.unstubAllGlobals());

function env(demo?: string) {
  const statement = { bind: () => statement };
  return {
    DEMO_MODE: demo,
    DB: { prepare: () => statement, batch: async () => [{ results: [] }, { results: [] }] },
  } as unknown as Env;
}

async function settings(reply: () => Promise<Response>, demo?: string) {
  const get = vi.fn(reply);
  vi.stubGlobal("fetch", get);
  return { body: await (await getSettings(env(demo))).json(), get };
}

test("settings report the running and latest versions", async () => {
  const { body, get } = await settings(async () => Response.json({ version: "9.8.7" }));
  expect(body).toMatchObject({ version, latest: "9.8.7" });
  expect(get).toHaveBeenCalledWith("https://registry.npmjs.org/jarshelf/latest", expect.objectContaining({
    redirect: "manual", cf: { cacheTtl: 3600, cacheEverything: true },
  }));
  expect(get.mock.calls[0]).toEqual([expect.any(String), expect.not.objectContaining({ headers: expect.anything() })]);
});

test.each([
  ["an HTTP error", async () => new Response("no", { status: 500 })],
  ["a redirect", async () => new Response(null, { status: 302, headers: { Location: "https://example.com" } })],
  ["a timeout", async () => { throw new DOMException("slow", "TimeoutError"); }],
  ["bad JSON", async () => new Response("<html>")],
  ["null JSON", async () => Response.json(null)],
  ["a prerelease", async () => Response.json({ version: "1.0.0-beta.1" })],
  ["a non-string", async () => Response.json({ version: 2 })],
])("latest is null after %s", async (_, reply) => {
  expect((await settings(reply)).body).toMatchObject({ version, latest: null });
});

test("the demo doesn't ask npm", async () => {
  const { body, get } = await settings(async () => Response.json({ version: "9.8.7" }), "true");
  expect(body).toMatchObject({ latest: null });
  expect(get).not.toHaveBeenCalled();
});

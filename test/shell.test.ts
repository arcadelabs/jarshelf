import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import project from "../package.json";
import { serviceWorker } from "../src/api/shell";

async function worker(network: () => Promise<Response>) {
  const cached = async () => new Response("cached");
  const listeners: Record<string, (event: unknown) => void> = {};
  runInNewContext(await serviceWorker().text(), {
    URL, Response, fetch: network,
    location: { origin: "https://repo.example" },
    caches: { match: cached, open: async () => ({ match: cached }) },
    self: { addEventListener: (name: string, run: (event: unknown) => void) => { listeners[name] = run; } },
  });
  return async (path: string) => {
    let answer: Promise<Response> | undefined;
    listeners.fetch({
      request: { method: "GET", mode: "no-cors", url: "https://repo.example" + path },
      respondWith: (response: Promise<Response>) => { answer = response; },
    });
    return (await answer)?.text();
  };
}

const app = "/assets/app.js?v=" + project.version;

test("a new deploy replaces cached assets even when the version is the same", async () => {
  const get = await worker(async () => new Response("deployed"));
  expect(await get(app)).toBe("deployed");
});

test("cached assets are used offline", async () => {
  const get = await worker(async () => { throw new TypeError("offline"); });
  expect(await get(app)).toBe("cached");
});

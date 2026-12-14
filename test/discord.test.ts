import { afterEach, expect, test, vi } from "vitest";
import { sendDiscord } from "../src/repo/deploy-notice";

afterEach(() => vi.unstubAllGlobals());

test.each([
  [500, undefined, 1],
  [429, undefined, 1],
  [429, "0", 2],
  [503, "0", 1],
])("Discord HTTP %i with Retry-After %s gets %i attempt(s)", async (status, retry, attempts) => {
  const post = vi.fn().mockResolvedValueOnce(new Response(null, {
    status, headers: retry === undefined ? {} : { "Retry-After": retry },
  })).mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", post);
  expect(await sendDiscord("https://discord.example/webhook", "{}")).toBe(attempts === 2);
  expect(post).toHaveBeenCalledTimes(attempts);
});

test("Discord retries a network error once", async () => {
  const post = vi.fn().mockRejectedValueOnce(new TypeError("Network error"))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", post);
  expect(await sendDiscord("https://discord.example/webhook", "{}")).toBe(true);
  expect(post).toHaveBeenCalledTimes(2);
});

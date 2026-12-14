import { Readable } from "node:stream";

const url = process.argv[2];
const secret = process.env.BENCHMARK_SECRET;
if (!url || !secret) {
  console.error("Usage: set BENCHMARK_SECRET and run node scripts/benchmark/send.mjs <worker-url>");
  process.exit(1);
}
const chunk = Buffer.alloc(64 * 1024);
for (const mb of [1, 5, 20, 50]) {
  const length = mb * 1_000_000;
  const body = Readable.from((function* () {
    for (let offset = 0; offset < length; offset += chunk.length) {
      yield chunk.subarray(0, Math.min(chunk.length, length - offset));
    }
  })());
  const started = performance.now();
  const response = await fetch(new URL("/" + mb, url), {
    method: "POST", body, duplex: "half",
    headers: { Authorization: "Bearer " + secret, "Content-Length": String(length) },
  });
  if (!response.ok) throw new Error(`${mb} MB: HTTP ${response.status}`);
  const result = await response.json();
  console.log(`${mb} MB | wall ${Math.round(performance.now() - started)} ms | SHA-256 ${result.sha256}`);
}

import { spawnSync } from "node:child_process";
import { wrangler } from "./wrangler.mjs";

const args = process.argv.slice(2);

if (args.length !== 0 && !(args.length === 2 && args[0] === "--env" &&
  ["production", "demo"].includes(args[1]))) {
  console.error("Usage: npm run deploy [-- --env production|demo]");
  process.exit(1);
}

for (const command of [["d1", "migrations", "apply", "DB", "--remote"], ["deploy"]]) {
  const result = spawnSync(process.execPath, [wrangler, ...command, ...args], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

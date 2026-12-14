import { build } from "esbuild";
import { chmod } from "node:fs/promises";

const file = "bin/jarshelf.mjs";
await build({
  entryPoints: ["src/cli/main.mjs"],
  platform: "node",
  target: "node22",
  format: "esm",
  bundle: true,
  outfile: file,
});
await chmod(file, 0o755);

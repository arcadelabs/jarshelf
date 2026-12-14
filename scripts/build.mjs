import { build } from "esbuild";
import { rename, writeFile } from "node:fs/promises";

const { outputFiles } = await build({
  entryPoints: ["src/ui/app.ts"],
  bundle: true,
  target: "es2022",
  format: "esm",
  minify: true,
  write: false,
});
const file = "public/assets/app.js";
const staged = file + "." + process.pid;
await writeFile(staged, outputFiles[0].contents);
await rename(staged, file);

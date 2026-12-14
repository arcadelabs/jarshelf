import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const manifest = require.resolve("wrangler/package.json");
export const wrangler = join(dirname(manifest), require(manifest).bin.wrangler);

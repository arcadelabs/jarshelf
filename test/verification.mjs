import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { wrangler } from "../scripts/wrangler.mjs";

const durable = fileURLToPath(new URL("../.wrangler", import.meta.url));

export function toolVersion(bin, args, extra = {}) {
  try {
    return execFileSync(bin, args, {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, TMPDIR: durable, TMP: durable, TEMP: durable,
        WRANGLER_LOG_PATH: durable + "/verification-wrangler.log", WRANGLER_HIDE_BANNER: "true", ...extra },
      timeout: 10_000,
    }).trim().split(/\r?\n/);
  } catch {
    return [];
  }
}

export const nodeAndWrangler = {
  Node: process.version,
  Wrangler: toolVersion(process.execPath, [wrangler, "--version"]).join(" ") || "unavailable",
};

export async function receipt(name, versions, checks) {
  const directory = process.env.JARSHELF_RECEIPTS_DIR ?? resolve(durable, "receipts");
  await mkdir(directory, { recursive: true });
  const tools = Object.entries(versions).map(([tool, version]) => `${tool} ${version || "unavailable"}`).join(", ");
  const rows = Object.entries(checks).map(([check, result]) => `- ${check} (${result})`).join("\n");
  const file = resolve(directory, name.toLowerCase() + ".md");
  await writeFile(file, `# ${name}\n\n${new Date().toISOString().slice(0, 10)} UTC. ${tools}.\n\n${rows}\n`);
}

export function failure(error) {
  const detail = error.stderr?.toString() ?? error.message;
  if (detail.includes("listen EPERM")) return "fail, localhost listener denied";
  if (detail.includes("EACCES") || detail.includes("EPERM")) return "fail, sandbox denied access";
  return "fail";
}

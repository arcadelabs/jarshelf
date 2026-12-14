import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { failure, nodeAndWrangler, receipt, toolVersion } from "../verification.mjs";

const root = new URL("../..", import.meta.url);
const durable = fileURLToPath(new URL(".wrangler", root));
await mkdir(durable, { recursive: true });
const env = { ...process.env, TMPDIR: durable, TMP: durable, TEMP: durable, GRADLE_USER_HOME: durable + "/compat-cache/gradle-tools" };
const jdk = toolVersion("javac", ["-version"]).find((line) => line.startsWith("javac "));
const maven = toolVersion(env.MAVEN_BIN ?? "mvn", ["-v"]).find((line) => line.includes("Maven 3.9."));
const gradle = (major) => toolVersion(env[`GRADLE_${major}_BIN`] ?? "gradle", ["--version"], env)
  .find((line) => line.startsWith(`Gradle ${major}.`));
const gradle8 = gradle(8);
const gradle9 = gradle(9);
const versions = {
  ...nodeAndWrangler, JDK: jdk?.slice(6), Maven: maven?.match(/Maven (\S+)/)?.[1],
  "Gradle 8": gradle8?.slice(7), "Gradle 9": gradle9?.slice(7),
};
const checks = {};
for (const [name, mode, ready] of [
  ["60 MB upload and 101 MB rejection", "upload", true],
  ["Maven publish and resolve", "maven", jdk && maven],
  ["Gradle 8 publish and resolve", "gradle8", jdk && gradle8],
  ["Gradle 9 publish and resolve", "gradle9", jdk && gradle9],
  ["Paper plugin build", "paper", jdk && gradle9],
]) {
  if (!ready) {
    checks[name] = "skip, tool unavailable";
    continue;
  }
  const args = mode === "paper" ? ["test/compat/paper.mjs"] : ["test/compat/run.mjs", mode];
  const run = spawnSync(process.execPath, args, { cwd: root, env, encoding: "utf8" });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr.slice(-2000));
  checks[name] = run.status === 0 ? run.stdout.includes("SKIP") ? "skip, tool unavailable" : "pass" : failure(run);
  if (run.status !== 0) process.exitCode = 1;
}
await receipt("Compatibility", versions, checks);

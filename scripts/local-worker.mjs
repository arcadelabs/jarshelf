import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { wrangler } from "./wrangler.mjs";

export async function localWorker({ entrypoint, seed, environment, variables } = {}) {
  const parent = resolve(".wrangler");
  await mkdir(parent, { recursive: true });
  const state = await mkdtemp(resolve(parent, "test-"));
  const envArgs = environment ? ["--env", environment] : [];
  const localVars = Object.entries(variables ?? {}).flatMap(([name, value]) => ["--var", name + ":" + value]);
  const localEnv = {
    ...process.env,
    ...variables,
    CI: "1",
    TMPDIR: state,
    TMP: state,
    TEMP: state,
    WRANGLER_LOG_PATH: resolve(state, "wrangler.log"),
    WRANGLER_REGISTRY_PATH: resolve(state, "registry"),
    WRANGLER_SEND_METRICS: "false",
    SETUP_SECRET: "local-tests-fake-setup-secret",
    SESSION_SECRET: "local-tests-fake-session-secret",
  };
  let child;
  async function close() {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await rm(state, { recursive: true, force: true });
  }

  try {
    execFileSync(process.execPath, [
      wrangler, "d1", "migrations", "apply", "DB", "--local", "--persist-to", state, ...envArgs,
    ], { env: localEnv, stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 });
    if (seed) {
      execFileSync(process.execPath, [
        wrangler, "d1", "execute", "DB", "--command", seed, "--local", "--persist-to", state, ...envArgs,
      ], { env: localEnv, stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 });
    }
    child = spawn(process.execPath, [
      wrangler, "dev", ...(entrypoint ? [entrypoint] : []), "--local", "--port", "0", "--ip", "127.0.0.1", "--inspector-port", "0", "--persist-to", state, ...envArgs, ...localVars,
    ], { env: localEnv, stdio: ["ignore", "pipe", "pipe"] });
    const url = await new Promise((ready, fail) => {
      let output = "";
      const timer = setTimeout(() => fail(new Error(output || "Wrangler didn't start")), 15_000);
      const finish = (error, url) => {
        clearTimeout(timer);
        if (error) fail(error);
        else ready(url);
      };
      child.stdout.on("data", (chunk) => {
        output += chunk;
        const url = /Ready on (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
        if (url) finish(null, url);
      });
      child.stderr.on("data", (chunk) => { output += chunk; });
      child.once("error", finish);
      child.once("exit", () => finish(new Error(output || "Wrangler exited before starting")));
    });
    return { url, close };
  } catch (error) {
    await close();
    throw error;
  }
}

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";

const script = resolve("scripts/update.mjs");
let root;
let env;
let count = 0;

beforeAll(() => {
  mkdirSync(".wrangler", { recursive: true });
  root = mkdtempSync(resolve(".wrangler", "update-test-"));
  env = {
    ...process.env,
    TMPDIR: root,
    GIT_CEILING_DIRECTORIES: root,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com",
    npm_config_offline: "true", npm_config_audit: "false", npm_config_fund: "false",
    npm_config_cache: join(root, "npm-cache"),
  };
  delete env.npm_execpath;
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
const read = (repo, file) => readFileSync(join(repo, file), "utf8");

function commit(repo, files) {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "change");
}

const manifest = (version) => ({
  "package.json": JSON.stringify({ name: "fake", version, scripts: { deploy: "node deploy.mjs" } }, null, 2),
  "package-lock.json": JSON.stringify({
    name: "fake", version, lockfileVersion: 3, requires: true, packages: { "": { name: "fake", version } },
  }, null, 2),
});

const config = (name, extra = "") => `{\n  "name": "${name}",\n  "a": 1,\n  "b": 2,\n  "c": 3,\n  "d": 4${extra}\n}\n`;

function init() {
  const repo = join(root, "repo-" + ++count);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  return repo;
}

function source() {
  const repo = init();
  commit(repo, {
    ...manifest("1.0.0"),
    ".gitignore": "deployed\n",
    // The stub stands in for the real deploy and records its arguments.
    "deploy.mjs": `import { writeFileSync } from "node:fs";\nwriteFileSync("deployed", process.argv.slice(2).join(" "));\n`,
    ".github/workflows/check.yml": "one\n",
    "wrangler.jsonc": config("jarshelf"),
    "app.txt": "old\n",
  });
  return repo;
}

function clone(upstream) {
  const repo = join(root, "repo-" + ++count);
  git(root, "clone", "-q", upstream, repo);
  return repo;
}

function buttonCopy(upstream) {
  const repo = init();
  const files = ["package.json", "package-lock.json", ".gitignore", "deploy.mjs", "app.txt"];
  commit(repo, {
    ...Object.fromEntries(files.map((file) => [file, read(upstream, file)])),
    "wrangler.jsonc": config("mine", ',\n  "database_id": "abc"'),
  });
  return repo;
}

const update = (repo, upstream, ...args) => spawnSync(process.execPath, [script, ...args], {
  cwd: repo, env: { ...env, JARSHELF_UPSTREAM: upstream }, encoding: "utf8", timeout: 30_000,
});

test("refuses a dirty tree and a detached HEAD", () => {
  const upstream = source();
  const repo = clone(upstream);
  writeFileSync(join(repo, "app.txt"), "mine\n");
  const dirty = update(repo, upstream);
  expect(dirty.status).toBe(1);
  expect(dirty.stderr).toContain("app.txt");
  expect(read(repo, "app.txt")).toBe("mine\n");
  git(repo, "commit", "-q", "-am", "mine");
  git(repo, "checkout", "-q", "--detach");
  const detached = update(repo, upstream);
  expect(detached.status).toBe(1);
  expect(detached.stderr).toContain("not on a branch");
  expect(existsSync(join(repo, "deployed"))).toBe(false);
}, 30_000);

test("does nothing when current, then fast-forwards and deploys", () => {
  const upstream = source();
  const repo = clone(upstream);
  const current = update(repo, upstream);
  expect(current.status, current.stderr).toBe(0);
  expect(current.stdout).toContain("Already up to date (1.0.0)");
  expect(existsSync(join(repo, "deployed"))).toBe(false);
  commit(upstream, manifest("1.1.0"));
  const next = update(repo, upstream, "--env", "demo");
  expect(next.status, next.stderr).toBe(0);
  expect(next.stdout).toContain("Updated 1.0.0 -> 1.1.0");
  expect(next.stdout).not.toContain("git push");
  expect(git(repo, "rev-parse", "HEAD")).toBe(git(upstream, "rev-parse", "HEAD"));
  expect(read(repo, "deployed")).toBe("--env demo");
}, 30_000);

test("merges into a button copy twice without adding workflows", () => {
  const upstream = source();
  const repo = buttonCopy(upstream);
  const current = update(repo, upstream);
  expect(current.status, current.stderr).toBe(0);
  expect(current.stdout).toContain("Already up to date");
  for (const [version, workflow] of [["1.1.0", "two\n"], ["1.2.0", "three\n"]]) {
    commit(upstream, {
      ...manifest(version), ".github/workflows/check.yml": workflow, "app.txt": version,
      "wrangler.jsonc": config("jarshelf").replace('"b": 2', `"b": "${version}"`),
    });
    const result = update(repo, upstream);
    expect(result.status, result.stderr).toBe(0);
    expect(read(repo, "app.txt")).toBe(version);
    expect(read(repo, "wrangler.jsonc")).toContain('"database_id": "abc"');
    expect(read(repo, "wrangler.jsonc")).toContain(`"b": "${version}"`);
    expect(existsSync(join(repo, ".github"))).toBe(false);
    expect(git(repo, "status", "--porcelain")).toBe("");
  }
}, 40_000);

test("leaves a conflict for the user and doesn't deploy", () => {
  const upstream = source();
  const repo = clone(upstream);
  commit(repo, { "app.txt": "mine\n" });
  commit(upstream, { "app.txt": "theirs\n" });
  const result = update(repo, upstream);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("app.txt");
  expect(result.stderr).toContain("git merge --abort");
  expect(read(repo, "app.txt")).toContain("mine");
  expect(existsSync(join(repo, "deployed"))).toBe(false);
}, 30_000);

test("changes nothing when a copy can't be matched", () => {
  const upstream = source();
  const repo = buttonCopy(upstream);
  commit(repo, { "app.txt": "rewritten\n" });
  git(repo, "reset", "-q", "--soft", "HEAD~1");
  git(repo, "commit", "-q", "--amend", "-m", "import");
  const head = git(repo, "rev-parse", "HEAD");
  commit(upstream, manifest("1.1.0"));
  const result = update(repo, upstream);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Couldn't match");
  expect(git(repo, "rev-parse", "HEAD")).toBe(head);
}, 30_000);

// Only Node built-ins: an older copy can run this file from .git/ to get its first update.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const upstream = process.env.JARSHELF_UPSTREAM || "https://github.com/arcadelabs/jarshelf.git";
const args = process.argv.slice(2);

function die(message) {
  console.error(message);
  process.exit(1);
}

// Remote URLs can carry tokens.
const scrub = (text) => text.replace(/\/\/[^/\s'"]+@/g, "//***@");

function git(...command) {
  const result = spawnSync("git", command, { encoding: "utf8", maxBuffer: 1 << 26 });
  if (result.error) die("Couldn't run git: " + result.error.message);
  return { ok: result.status === 0, out: result.stdout.trim(), err: scrub(result.stderr.trim()) };
}

function must(...command) {
  const result = git(...command);
  if (!result.ok) die(`git ${command[0]} failed:\n${result.err || scrub(result.out)}`);
  return result.out;
}

const version = () => JSON.parse(readFileSync("package.json", "utf8")).version;

function npm(...command) {
  const cli = process.env.npm_execpath;
  const result = cli
    ? spawnSync(process.execPath, [cli, ...command], { stdio: "inherit" })
    : spawnSync("npm", command, { stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) {
    die(`\nThe code is updated but not deployed. Fix the error above, then run:\n  npm ci && npm run deploy${
      args.length ? " -- " + args.join(" ") : ""}`);
  }
}

function findRemote() {
  const jarshelf = /github\.com[:/]arcadelabs\/jarshelf(\.git)?\/?$/i;
  return must("remote").split("\n").filter(Boolean).find((name) => {
    const url = git("remote", "get-url", name).out;
    return url === upstream || jarshelf.test(url);
  });
}

const upToDate = () => {
  console.log(`Already up to date (${version()}). Nothing deployed. To redeploy anyway: npm run deploy`);
  process.exit(0);
};

// A Deploy to Cloudflare copy starts from one fresh commit, so git sees no shared history.
// Record the Jarshelf commit it was made from, without changing any file.
function link(target) {
  if (must("rev-parse", "--is-shallow-repository") === "true") {
    die("This is a shallow clone. Run git fetch --unshallow, then try again.");
  }
  const roots = must("rev-list", "--max-parents=0", "HEAD").split("\n");
  const commits = must("rev-list", "--reverse", "--topo-order", target).split("\n");
  // Cloudflare rewrites the wrangler config, leaves out workflows and may touch package files.
  const changed = [":(exclude)wrangler.jsonc", ":(exclude).github"];
  const same = (commit, excluded) => git("diff", "--quiet", roots[0], commit, "--", ".", ...excluded).ok;
  const release = (commit) => {
    const file = git("show", commit + ":package.json");
    return file.ok && JSON.parse(file.out).version;
  };
  const imported = release(roots[0]);
  // Oldest match on purpose: too old can only cause a conflict, too new would silently skip changes.
  const base = roots.length === 1 && (commits.find((commit) => same(commit, changed)) ??
    commits.find((commit) => release(commit) === imported &&
      same(commit, [...changed, ":(exclude)package.json", ":(exclude)package-lock.json"])));
  if (!base) {
    die("Couldn't match this copy to a Jarshelf commit, so nothing was changed. See docs/updating.md.");
  }
  if (base === target) upToDate();
  must("merge", "-s", "ours", "--allow-unrelated-histories", "--no-edit", base);
}

function merge(target) {
  // Button copies have no workflows, and GitHub rejects pushes that add them without extra rights.
  const workflows = must("ls-tree", "-r", "--name-only", "HEAD", "--", ".github/workflows");
  const result = git("merge", "--no-edit", ...(workflows ? [] : ["--no-ff", "--no-commit"]), target);
  const merging = git("rev-parse", "--quiet", "--verify", "MERGE_HEAD").ok;
  if (!result.ok && !merging) die("git merge failed:\n" + (result.err || result.out));
  if (!workflows) must("rm", "-r", "-q", "-f", "--ignore-unmatch", "--", ".github/workflows");
  const conflicts = must("diff", "--name-only", "--diff-filter=U");
  if (conflicts) {
    die(`Your changes and the new version conflict in:\n${conflicts}\n
Nothing was deployed. Fix those files (in wrangler.jsonc keep your own names and IDs), then:
  git add <files> && git commit
  npm ci && npm run deploy
Or undo the merge with: git merge --abort`);
  }
  if (git("rev-parse", "--quiet", "--verify", "MERGE_HEAD").ok) must("commit", "--no-edit");
}

if (args.length !== 0 && !(args.length === 2 && args[0] === "--env" &&
  ["production", "demo"].includes(args[1]))) {
  die("Usage: npm run update [-- --env production|demo]");
}
if (!git("symbolic-ref", "--quiet", "HEAD").ok) {
  die("You're not on a branch. Switch to the one you deploy from, then try again.");
}
const dirty = must("status", "--porcelain");
if (dirty) {
  die(`You have uncommitted changes:\n${dirty}\n\nCommit them (or move them away), then run this again.`);
}

const remote = findRemote();
must("fetch", "--quiet", remote ?? upstream, "main");
const target = must("rev-parse", "FETCH_HEAD");
if (git("merge-base", "--is-ancestor", target, "HEAD").ok) upToDate();

const before = version();
if (!git("merge-base", "HEAD", target).ok) link(target);
merge(target);
npm("ci");
npm("run", "deploy", ...(args.length ? ["--", ...args] : []));
console.log(`\nUpdated ${before} -> ${version()} and deployed.`);
if (remote !== "origin" && git("remote", "get-url", "origin").ok) {
  console.log("Now run git push, so your repo (and Workers Builds, if you use it) has this version too.");
}

#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { coordinates, repoPath, segment } from "../maven/path.ts";
import { compareVersions } from "../maven/version.ts";

const usage = `jarshelf import --from <directory or Reposilite URL> --to <Jarshelf URL> [--token <name:secret>]
jarshelf rebuild --to <Jarshelf URL> --repo <repository> [--artifact <group path/artifact>] [--token <name:secret>]

JARSHELF_TOKEN can supply the destination token. JARSHELF_SOURCE_TOKEN can authenticate a Reposilite source.
`;

function argumentsFor(values, allowed) {
  const flags = new Map();
  for (let i = 0; i < values.length; i += 2) {
    const [flag, value] = values.slice(i, i + 2);
    if (!allowed.includes(flag) || value === undefined || value.startsWith("--") || flags.has(flag)) {
      throw new Error("Invalid arguments. Run jarshelf --help.");
    }
    flags.set(flag, value);
  }
  return flags;
}

function webURL(raw) {
  const url = new URL(raw);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("Use HTTPS or a local loopback URL.");
  }
  if (url.username || url.password || url.search || url.hash) throw new Error("Use a URL without credentials, a query or a fragment.");
  return url;
}

const encode = (path) => path.split("/").map(encodeURIComponent).join("/");
const strip = (path) => path.replace(/^\/+|\/+$/g, "");
const joinPath = (...parts) => parts.filter(Boolean).join("/");
const addPath = (url, path) => url.origin + "/" + encode(joinPath(strip(decodeURIComponent(url.pathname)), path));

function usablePart(name) {
  return segment.test(name) && name !== "." && name !== "..";
}

async function localFiles(root, current = "") {
  const files = [];
  for (const entry of await readdir(join(root, current), { withFileTypes: true })) {
    const path = joinPath(current, entry.name);
    if (!usablePart(entry.name) || entry.isSymbolicLink()) {
      throw new Error(`Unsupported entry in source: ${path}`);
    }
    if (entry.isDirectory()) files.push(...await localFiles(root, path));
    else if (entry.isFile()) {
      const full = resolve(root, path);
      files.push({
        path, open: async () => {
          const size = (await stat(full)).size;
          return { length: size, body: size ? createReadStream(full) : null };
        },
      });
    }
  }
  return files;
}

async function remoteFiles(source) {
  const root = strip(decodeURIComponent(source.pathname));
  const token = process.env.JARSHELF_SOURCE_TOKEN;
  const headers = { "Accept-Encoding": "identity" };
  if (token) headers.Authorization = "Basic " + Buffer.from(token).toString("base64");
  const files = [];
  async function walk(path) {
    const list = await fetch(new URL("/api/maven/details/" + encode(path), source), { headers, redirect: "error" });
    if (!list.ok) throw new Error(`Couldn't list ${path || "/"} (HTTP ${list.status})`);
    const data = await list.json();
    if (!Array.isArray(data.files)) throw new Error(`Expected a Reposilite directory at ${path || "/"}`);
    for (const entry of data.files) {
      if (typeof entry.name !== "string" || !usablePart(entry.name)) throw new Error("Source returned an invalid name.");
      const child = joinPath(path, entry.name);
      if (entry.type === "DIRECTORY") await walk(child);
      else if (entry.type === "FILE") {
        files.push({
          path: root ? child.slice(root.length + 1) : child,
          open: async () => {
            const response = await fetch(source.origin + "/" + encode(child), { headers, redirect: "error" });
            if (!response.ok) throw new Error(`Couldn't read ${child} (HTTP ${response.status})`);
            const length = response.headers.get("Content-Length");
            const numeric = Number(length);
            if (length === null || !/^\d+$/.test(length) || !Number.isSafeInteger(numeric) ||
              response.headers.get("Content-Encoding") && response.headers.get("Content-Encoding") !== "identity") {
              await response.body?.cancel();
              throw new Error(`Source needs to send the file length without content encoding for ${child}.`);
            }
            if (!numeric) {
              await response.body?.cancel();
              return { length: 0, body: null };
            }
            if (!response.body) throw new Error(`Source sent no body for ${child}.`);
            return { length: numeric, body: Readable.fromWeb(response.body) };
          },
        });
      }
    }
  }
  await walk(root);
  return files;
}

function ordered(files, destination, source) {
  const to = strip(decodeURIComponent(destination.pathname));
  const sourceRepo = source ? strip(decodeURIComponent(source.pathname)).split("/")[0] : "";
  return files.map((file) => {
    const path = joinPath(to, !to && sourceRepo ? sourceRepo : "", file.path);
    const parsed = repoPath("/" + path);
    if (!parsed || parsed.key !== path || parsed.item.length < 2) throw new Error(`Invalid Maven path: ${path}`);
    const coords = coordinates(parsed.item);
    return { ...file, path, scope: parsed.repo + "/" + (coords?.artifactPath ?? parsed.item.slice(0, -1).join("/")),
      version: coords?.version ?? null };
  }).sort((a, b) => {
    const scope = a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0;
    if (scope) return scope;
    if (a.version === null && b.version !== null) return 1;
    if (a.version !== null && b.version === null) return -1;
    const version = a.version !== null && b.version !== null ? compareVersions(a.version, b.version) : 0;
    return version || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  });
}

async function importFiles(flags, destination, authorization) {
  const from = flags.get("--from");
  if (!from) throw new Error("Pass --from with a directory or a Reposilite URL.");
  const source = /^https?:\/\//i.test(from) ? webURL(from) : null;
  const files = source ? await remoteFiles(source) : await localFiles(resolve(from));
  let imported = 0;
  let existing = 0;
  for (const file of ordered(files, destination, source)) {
    const target = destination.origin + "/" + encode(file.path);
    const head = await fetch(target, { method: "HEAD", headers: { Authorization: authorization }, redirect: "error" });
    if (head.ok && head.headers.get("X-Jarshelf-Checksum") !== "generated") {
      existing++;
      continue;
    }
    if (!head.ok && head.status !== 404) throw new Error(`Couldn't check ${file.path} (HTTP ${head.status})`);

    const { body, length } = await file.open();
    const result = await fetch(target, {
      method: "PUT", duplex: "half", body, redirect: "error",
      headers: { Authorization: authorization, "Content-Length": String(length) },
    });
    await result.body?.cancel();
    if (result.status === 409) existing++;
    else if (result.ok) imported++;
    else throw new Error(`Couldn't upload ${file.path} (HTTP ${result.status})`);
  }
  console.log(`Imported ${imported}. Skipped ${existing} existing files.`);
}

async function rebuild(flags, destination, authorization) {
  const repo = flags.get("--repo");
  if (!repo) throw new Error("Pass --repo with a hosted repository name.");
  const artifact = flags.get("--artifact");
  let after;
  let total = 0;
  do {
    const result = await fetch(addPath(destination, "api/maven/rebuild"), {
      method: "POST", redirect: "error",
      headers: { Authorization: authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ repo, artifact, after }),
    });
    if (!result.ok) throw new Error(`Metadata rebuild failed (HTTP ${result.status})`);
    const data = await result.json();
    total += Number(data.rebuilt);
    after = data.next;
  } while (after);
  console.log(`Rebuilt metadata for ${total} artifacts.`);
}

try {
  const [command, ...values] = process.argv.slice(2);
  if (!command || command === "--help" || values.includes("--help")) {
    console.log(usage);
  } else {
    if (command !== "import" && command !== "rebuild") throw new Error("Unknown command. Run jarshelf --help.");
    const flags = argumentsFor(values, command === "import"
      ? ["--from", "--to", "--token"] : ["--repo", "--artifact", "--to", "--token"]);
    const token = flags.get("--token") ?? process.env.JARSHELF_TOKEN;
    if (!token || !token.includes(":") || !flags.has("--to")) throw new Error("Pass --to and a token. Run jarshelf --help.");
    const destination = webURL(flags.get("--to"));
    const authorization = "Bearer " + token;
    if (command === "import") await importFiles(flags, destination, authorization);
    else await rebuild(flags, destination, authorization);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

import { hex } from "../auth/token";
import { directoryPageSize, inlineChecksumLimit, mutableFileAge, publicFileAge } from "../config";
import { escapeMarkup } from "../text";
import { checksumSuffix, coordinates } from "../maven/path";

const algorithms: Record<string, string> = {
  md5: "MD5", sha1: "SHA-1", sha256: "SHA-256", sha512: "SHA-512",
};

export type Repo = {
  name: string;
  kind: "hosted" | "proxy" | "group";
  policy: "release" | "snapshot" | "mixed";
  public: number;
};

export function contentType(key: string) {
  if (key.endsWith(".xml") || key.endsWith(".pom")) return "text/xml; charset=utf-8";
  if (key.endsWith(".module")) return "application/json";
  if (key.endsWith(".asc") || checksumSuffix.test(key)) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

export function downloadHeaders(key: string, repo: Repo, item: string[]) {
  const type = contentType(key);
  const headers = new Headers({
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
  });
  if (type === "application/octet-stream") headers.set("Content-Disposition", "attachment");
  if (!repo.public) {
    headers.set("Cache-Control", "private, no-store");
    return headers;
  }

  headers.set("Access-Control-Allow-Origin", "*");
  const coords = coordinates(item);
  const immutable = coords && !coords.snapshot && !coords.metadata;
  headers.set("Cache-Control", immutable
    ? `public, max-age=${publicFileAge}, immutable`
    : `public, max-age=${mutableFileAge}`);
  return headers;
}

function matched(request: Request, etag: string) {
  return request.headers.get("If-None-Match")?.split(",").some((entry) =>
    entry.trim() === "*" || entry.trim().replace(/^W\//, "") === etag);
}

function getRange(value: string, size: number) {
  const bounds = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!bounds || !size || (!bounds[1] && !bounds[2])) return;
  if (!bounds[1]) {
    const length = Math.min(Number(bounds[2]), size);
    if (length > 0) return { offset: size - length, length };
    return;
  }
  const offset = Number(bounds[1]);
  const end = bounds[2] ? Math.min(Number(bounds[2]), size - 1) : size - 1;
  if (offset >= size || end < offset) return;
  return { offset, length: end - offset + 1 };
}

function missing(headers: Headers) {
  headers.set("Cache-Control", "no-store");
  return new Response("Not found", { status: 404, headers });
}

export async function download(request: Request, env: Env, repo: Repo, item: string[], key: string) {
  const headers = downloadHeaders(key, repo, item);
  const rangeHeader = request.headers.get("Range");
  const whole = request.method === "GET" && !rangeHeader;
  const object = whole ? await env.STORAGE.get(key) : await env.STORAGE.head(key);
  if (!object) {
    const algorithm = checksumSuffix.exec(key)?.[1];
    if (!algorithm) return missing(headers);
    const source = await env.STORAGE.head(key.slice(0, -(algorithm.length + 1)));
    if (!source || source.size > inlineChecksumLimit) return missing(headers);
    const etag = `"${source.etag}-${algorithm}"`;
    headers.set("ETag", etag);
    headers.set("X-Jarshelf-Checksum", "generated");
    headers.set("Content-Length", String({ md5: 32, sha1: 40, sha256: 64, sha512: 128 }[algorithm]));
    if (matched(request, etag)) return new Response(null, { status: 304, headers });
    if (request.method === "HEAD") return new Response(null, { headers });
    const bytes = await env.STORAGE.get(source.key, { onlyIf: { etagMatches: source.etag } });
    if (!bytes || !("body" in bytes)) return new Response("File changed. Try again.", { status: 409 });
    const digest = await crypto.subtle.digest(algorithms[algorithm], await bytes.arrayBuffer());
    return new Response(hex(digest), { headers });
  }

  headers.set("ETag", object.httpEtag);
  headers.set("Last-Modified", object.uploaded.toUTCString());
  headers.set("Accept-Ranges", "bytes");
  if (matched(request, object.httpEtag)) {
    if ("body" in object) await (object as R2ObjectBody).body.cancel();
    return new Response(null, { status: 304, headers });
  }
  headers.set("Content-Length", String(object.size));
  if (request.method === "HEAD") return new Response(null, { headers });
  if (whole) return new Response((object as R2ObjectBody).body, { headers });

  const ifRange = request.headers.get("If-Range");
  const range = rangeHeader && (!ifRange || ifRange === object.httpEtag || ifRange === object.uploaded.toUTCString())
    ? getRange(rangeHeader, object.size) : null;
  if (range === undefined) {
    headers.delete("Content-Length");
    headers.set("Content-Range", `bytes */${object.size}`);
    return new Response(null, { status: 416, headers });
  }
  const result = await env.STORAGE.get(key, {
    onlyIf: { etagMatches: object.etag },
    range: range ?? undefined,
  });
  if (!result || !("body" in result)) return new Response("File changed. Try again.", { status: 409 });
  if (!range) return new Response(result.body, { headers });
  headers.set("Content-Length", String(range.length));
  headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
  return new Response(result.body, { status: 206, headers });
}

export async function directory(request: Request, env: Env, repo: Repo, key: string) {
  const url = new URL(request.url);
  const cursor = url.searchParams.get("cursor") || undefined;
  const prefix = key + "/";
  const list = await env.STORAGE.list({ prefix, delimiter: "/", limit: directoryPageSize, cursor });
  const folders = list.delimitedPrefixes.map((entry) => entry.slice(prefix.length)).sort();
  const files = list.objects.filter((entry) => entry.key !== prefix).map((entry) => ({
    name: entry.key.slice(prefix.length), size: entry.size, uploaded: entry.uploaded.toISOString(),
  }));
  const next = list.truncated ? list.cursor : null;
  const headers = downloadHeaders("index", repo, []);
  headers.delete("Content-Disposition");

  if (url.searchParams.get("format") === "json") {
    if (request.method === "HEAD") {
      headers.set("Content-Type", "application/json");
      return new Response(null, { headers });
    }
    return Response.json({ folders, files, next }, { headers: { ...Object.fromEntries(headers), "Content-Type": "application/json" } });
  }

  headers.set("Content-Type", "text/html; charset=utf-8");
  const entries = [...folders, ...files.map(({ name }) => name)];
  const links = entries.map((name) =>
    `<li><a href="${encodeURIComponent(name.replace(/\/$/, ""))}${name.endsWith("/") ? "/" : ""}">${escapeMarkup(name)}</a></li>`,
  );
  if (next) links.push(`<li><a href="?cursor=${encodeURIComponent(next)}">Next page</a></li>`);
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escapeMarkup(prefix)}</title><h1>${escapeMarkup(prefix)}</h1><ul>${links.join("")}</ul></html>`;
  return new Response(request.method === "HEAD" ? null : html, { headers });
}

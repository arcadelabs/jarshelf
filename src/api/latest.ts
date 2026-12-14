import { authenticate, permits } from "../auth/token";
import type { ProxyRepo } from "../repo/proxy";
import { coordinates, repoPath, segment } from "../maven/path";
import { sortVersions } from "../maven/version";
import { latestBadge } from "./library";

const names = /^(?:api\/maven\/latest\/(version|details|file)|api\/badge\/(latest))\/(.+)$/;

export async function latest(request: Request, env: Env, url: URL) {
  const match = names.exec(url.pathname.slice(1));
  if (!match) return new Response("Not found", { status: 404 });
  const variant = match[1] ?? "badge";
  const target = repoPath("/" + match[3]);
  if (!target || target.directory || target.item.length < 2) return new Response("Invalid artifact", { status: 400 });
  const repo = await env.DB.prepare("SELECT * FROM repos WHERE name = ?").bind(target.repo).first<ProxyRepo>();
  if (!repo || env.DEMO_MODE === "true" && repo.kind === "proxy") return new Response("Repository not found", { status: 404 });
  const artifact = target.item.join("/");
  if (!repo.public && env.DEMO_MODE !== "true") {
    if (variant === "badge") return new Response("Artifact not found", { status: 404 });
    const token = await authenticate(request, env);
    if (token instanceof Response) return token;
    if (!await permits(env, token, repo.name, artifact, false)) return new Response("Access denied", { status: 403 });
  }

  const filter = url.searchParams.get("filter") || "";
  const type = url.searchParams.get("type") || "";
  const classifier = url.searchParams.get("classifier") || "";
  const extension = url.searchParams.get("extension");
  if (filter.length > 255 || classifier && !segment.test(classifier) ||
    extension && !segment.test(extension) || !["", "raw", "release", "snapshot"].includes(type)) {
    return new Response("Invalid version filter", { status: 400 });
  }

  const needsFile = variant !== "badge" && (variant !== "version" || extension !== null || !!classifier);
  const { results } = await env.DB.prepare(`SELECT v.version, f.key FROM versions v
    LEFT JOIN files f ON ? = 1 AND f.repo = v.repo AND f.artifact_path = v.artifact_path AND f.version = v.version
    WHERE v.repo = ? AND v.artifact_path = ? ORDER BY f.uploaded_at DESC, f.key DESC`)
    .bind(Number(needsFile), repo.name, artifact).all<{ version: string; key: string | null }>();
  const files = new Map<string, string[]>();
  for (const { version, key } of results) {
    if (!files.has(version)) files.set(version, []);
    if (key !== null) files.get(version)!.push(key);
  }
  const versions = sortVersions(Array.from(files.keys(), (version) => ({ version }))).reverse().filter(({ version }) =>
    version.startsWith(filter) && (type !== "snapshot" || version.endsWith("-SNAPSHOT")) &&
    (type !== "release" || !version.endsWith("-SNAPSHOT")),
  );
  const end = (classifier ? "-" + classifier : "") + (extension === "" ? "" : "." + (extension ?? "jar"));
  for (const { version } of versions) {
    const snapshot = version.endsWith("-SNAPSHOT");
    if (variant === "badge") {
      const label = url.searchParams.get("name")?.slice(0, 32) || "latest";
      const color = url.searchParams.get("color")?.replace(/^#/, "");
      const named: Record<string, string> = { red: "c52121", blue: "075eab", green: "176b31", grey: "454545" };
      return latestBadge(label, version,
        color && (/^[a-f0-9]{6}$/i.test(color) ? color : Object.hasOwn(named, color) ? named[color] : undefined) || undefined);
    }
    if (variant === "version" && extension === null && !classifier) {
      return type === "raw" ? new Response(version) : Response.json({ version, snapshot });
    }

    const file = files.get(version)!.find((key) => {
      const path = key.split("/").slice(1);
      if (!coordinates(path) || !key.endsWith(end)) return false;
      const name = path.at(-1)!;
      const base = name.slice(0, name.length - end.length);
      const expected = target.item.at(-1)! + "-" + version;
      return base === expected || snapshot && base.startsWith(expected.slice(0, -8)) &&
        /^\d{8}\.\d{6}-\d+$/.test(base.slice(expected.length - 8));
    });
    if (!file) continue;
    if (variant === "version") return type === "raw" ? new Response(version) : Response.json({ version, snapshot });
    if (variant === "details") return Response.json({ type: "FILE", name: file.split("/").at(-1) });
    return Response.redirect(url.origin + "/" + file.split("/").map(encodeURIComponent).join("/"), 302);
  }
  return new Response("Artifact not found", { status: 404 });
}

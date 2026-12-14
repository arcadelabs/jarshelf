import { login, logout, jsonBody, session, sessionUser, validWrite } from "../auth/session";
import { challenge } from "../auth/token";
import { repoPath } from "../maven/path";
import { sortVersions } from "../maven/version";
import { canManage, latestBadge, library, overview, repositories, search } from "./library";
import { editRepository } from "./repositories";
import { getSettings, putSettings, testDiscord } from "./settings";
import { listTokens, putToken, revokeToken } from "./tokens";

function deny(status = 403) {
  return new Response("Access denied", { status });
}

function targetPath(repo: string, path: string) {
  return repoPath(path ? `/${repo}/${path}` : `/${repo}`);
}

export async function dashboardAPI(request: Request, env: Env) {
  const url = new URL(request.url);
  const route = url.pathname.slice("/api/".length);
  if (route.startsWith("badge/latest/") && request.method === "GET") {
    const target = repoPath("/" + route.slice("badge/latest/".length));
    if (!target || target.directory || target.item.length < 2) return new Response("Invalid artifact", { status: 400 });
    const { results } = await env.DB.prepare(`SELECT v.version FROM versions v JOIN repos r ON r.name = v.repo
      WHERE v.repo = ? AND v.artifact_path = ? AND r.public = 1`)
      .bind(target.repo, target.item.join("/")).all<{ version: string }>();
    const version = sortVersions(results).at(-1)?.version;
    if (!version) return new Response("Artifact not found", { status: 404 });
    const name = url.searchParams.get("name")?.slice(0, 32) || "latest";
    const color = url.searchParams.get("color");
    return latestBadge(name, version, color && /^[a-f0-9]{6}$/i.test(color) ? color : undefined);
  }
  const reading = request.method === "GET";
  if (!reading && request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let target;
  if (["browse", "file", "artifact"].includes(route)) {
    target = targetPath(url.searchParams.get("repo") ?? "", url.searchParams.get("path") ?? "");
    if (!target || (route !== "browse" && target.item.length < 2)) {
      return new Response("Invalid Maven path", { status: 400 });
    }
  }

  const data = await session(request, env);
  if (!reading && !validWrite(request, data)) return deny();
  if (!reading && route === "login") return login(request, env);

  const user = await sessionUser(env, data);
  if (reading) {
    if (route === "session") return Response.json({ name: user?.name ?? null, admin: Boolean(user?.admin) });
    if (route === "overview") return overview(env, user);
    if (route === "repositories") return Response.json({ repos: await repositories(env, user) });
    if (route === "search") return search(env, user, url.searchParams.get("q") ?? "");
    if (target) {
      const result = await library(env, user, url, route, target);
      return result.status === 401 ? challenge() : result;
    }
    if (route !== "settings" && route !== "tokens") return new Response("Not found", { status: 404 });
    if (!user) return challenge();
    if (!user.admin) return deny();
    return route === "tokens" ? listTokens(env) : getSettings(env);
  }

  if (!user) return challenge();
  if (route === "logout") return logout(env, user);
  const input = await jsonBody(request);
  if (!input) return new Response("Invalid form", { status: 400 });

  if (route === "version/delete") {
    const { repo, artifact, version } = input;
    if (typeof repo !== "string" || typeof artifact !== "string" || typeof version !== "string") {
      return new Response("Invalid Maven path", { status: 400 });
    }
    const path = targetPath(repo, artifact + "/" + version);
    if (!path || path.item.length < 3 || path.item.at(-1) !== version || path.item.slice(0, -1).join("/") !== artifact) {
      return new Response("Invalid Maven path", { status: 400 });
    }
    if (!await canManage(env, user, path.repo, artifact + "/" + version)) return deny();
    const found = await env.ARTIFACTS.getByName(path.repo + "/" + artifact)
      .deleteVersion(path.repo, artifact, version, user.name);
    return new Response(null, { status: found ? 204 : 404 });
  }

  if (!user.admin) return deny();
  if (route === "tokens/create" || route === "tokens/update") return putToken(env, user, input, route.endsWith("/create"));
  if (route === "tokens/revoke") return revokeToken(env, user, input);
  if (route === "repositories/create" || route === "repositories/update") {
    return editRepository(env, user.name, input, route.endsWith("/create"));
  }
  if (route === "settings") return putSettings(env, user.name, input);
  if (route === "settings/discord") return testDiscord(env, user.name);
  return new Response("Not found", { status: 404 });
}

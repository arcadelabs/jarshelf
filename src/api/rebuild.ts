import { audit } from "../audit";
import { authenticate, challenge } from "../auth/token";
import { repoPath } from "../maven/path";
import { jsonBody } from "../auth/session";

export async function rebuild(env: Env, actor: string, data: Record<string, unknown>) {
  const { repo, artifact, after } = data;
  if (typeof repo !== "string" || repoPath("/" + repo)?.repo !== repo ||
    (artifact !== undefined && typeof artifact !== "string") ||
    (after !== undefined && typeof after !== "string")) return new Response("Invalid Maven path", { status: 400 });

  if (artifact) {
    const target = repoPath(`/${repo}/${artifact}`);
    if (!target || target.directory || target.item.length < 2 || target.item.join("/") !== artifact) {
      return new Response("Invalid artifact path", { status: 400 });
    }
  }
  const exists = await env.DB.prepare("SELECT 1 FROM repos WHERE name = ? AND kind = 'hosted'").bind(repo).first();
  if (!exists) return new Response("Hosted repository not found", { status: 404 });
  const pageSize = 10;
  const { results } = artifact ? { results: [{ artifact_path: artifact }] } :
    await env.DB.prepare(`SELECT DISTINCT artifact_path FROM versions WHERE repo = ? AND artifact_path > ?
      ORDER BY artifact_path LIMIT ?`).bind(repo, after ?? "", pageSize + 1).all<{ artifact_path: string }>();
  const page = results.slice(0, pageSize);
  for (const { artifact_path: path } of page) {
    await env.ARTIFACTS.getByName(env.DEMO_MODE === "true" && repo === "sandbox" ? "demo/sandbox" : repo + "/" + path)
      .rebuild(repo, path);
  }
  await audit(env, "metadata.requested", actor, artifact ? repo + "/" + artifact : repo).run();
  return Response.json({ rebuilt: page.length, next: results.length > pageSize ? page.at(-1)?.artifact_path : null });
}

export async function cliRebuild(request: Request, env: Env) {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  if (!request.headers.has("Authorization")) return challenge();
  const user = await authenticate(request, env);
  if (user instanceof Response) return user;
  if (!user.admin) return new Response("Access denied", { status: 403 });
  const input = await jsonBody(request);
  if (!input) return new Response("Invalid form", { status: 400 });
  return rebuild(env, user.name, input);
}

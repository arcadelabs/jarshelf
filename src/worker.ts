import { DurableObject } from "cloudflare:workers";
import { project } from "./config";

export class ArtifactCoordinator extends DurableObject<Env> {}
export class Counters extends DurableObject<Env> {}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path !== "/api/health") return new Response("Not found", { status: 404 });
    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
    }

    const [d1, r2] = await Promise.allSettled([
      env.DB.prepare("SELECT name FROM repos LIMIT 1").all(),
      env.STORAGE.list({ limit: 1 }),
    ]);
    const database = d1.status === "fulfilled" && d1.value.success;
    const storage = r2.status === "fulfilled";

    return Response.json({
      version: project.version,
      d1: database ? "ok" : "error",
      r2: storage ? "ok" : "error",
    }, {
      status: database && storage ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    });
  },
} satisfies ExportedHandler<Env>;

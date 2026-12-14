import { auditDays, dayMs } from "../config";
import { retainSnapshots } from "./retention";

export async function hourly(env: Env, now: number) {
  if (env.DEMO_MODE === "true") await env.ARTIFACTS.getByName("demo/sandbox").wipeSandbox();
  await env.COUNTERS.getByName("downloads").flushDownloads();
  await env.COUNTERS.getByName("quota").recount();
  await retainSnapshots(env, now);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM audit WHERE id IN (SELECT id FROM audit WHERE at < ? ORDER BY at LIMIT 1000)")
      .bind(now - auditDays * dayMs),
    env.DB.prepare("DELETE FROM download_flushes WHERE at < ?").bind(now - 7 * dayMs),
  ]);
}

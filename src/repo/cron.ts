import { audit } from "../audit";
import { auditDays, dayMs, metadataRebuildBatch } from "../config";
import { retainSnapshots } from "./retention";

async function rebuildMetadata(env: Env, now: number) {
  const { results } = await env.DB.prepare(`SELECT repo, artifact_path, '' AS version, queued_at FROM metadata_rebuilds
    UNION ALL SELECT repo, artifact_path, version, queued_at FROM snapshot_metadata_rebuilds
    ORDER BY queued_at LIMIT ?`).bind(metadataRebuildBatch).all<{ repo: string; artifact_path: string; version: string }>();
  for (const { repo, artifact_path: path, version } of results) {
    const name = env.DEMO_MODE === "true" && repo === "sandbox" ? "demo/sandbox" : repo + "/" + path;
    try {
      await env.ARTIFACTS.getByName(name).rebuild(repo, path, version);
    } catch {
      await env.DB.batch([
        version
          ? env.DB.prepare("UPDATE snapshot_metadata_rebuilds SET queued_at = ? WHERE repo = ? AND artifact_path = ? AND version = ?").bind(now, repo, path, version)
          : env.DB.prepare("UPDATE metadata_rebuilds SET queued_at = ? WHERE repo = ? AND artifact_path = ?").bind(now, repo, path),
        audit(env, "metadata.retry_failed", "jarshelf", repo + "/" + path),
      ]);
    }
  }
}

export async function hourly(env: Env, now: number) {
  if (env.DEMO_MODE === "true") await env.ARTIFACTS.getByName("demo/sandbox").wipeSandbox();
  await env.COUNTERS.getByName("downloads").flushDownloads();
  await env.COUNTERS.getByName("quota").recount();
  await rebuildMetadata(env, now);
  await retainSnapshots(env, now);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM audit WHERE id IN (SELECT id FROM audit WHERE at < ? ORDER BY at LIMIT 1000)")
      .bind(now - auditDays * dayMs),
    env.DB.prepare("DELETE FROM download_flushes WHERE at < ?").bind(now - 7 * dayMs),
  ]);
}

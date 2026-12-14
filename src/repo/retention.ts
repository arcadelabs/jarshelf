import { dayMs, snapshotBuilds, snapshotDays } from "../config";

export function retentionPlan(
  files: { key: string; uploaded_at: number }[], name: string, version: string, keep: number, days: number, now: number,
) {
  if (!files.length || !version.endsWith("-SNAPSHOT")) return { whole: false, old: [] as string[] };
  const newest = files.reduce((max, file) => Math.max(max, file.uploaded_at), 0);
  if (newest < now - days * dayMs) return { whole: true, old: [] as string[] };

  const prefix = name + "-" + version.slice(0, -8);
  const builds = new Map<string, string[]>();
  for (const { key } of files) {
    const file = key.split("/").at(-1)!;
    if (!file.startsWith(prefix)) continue;
    const build = /^(\d{8}\.\d{6})-(\d+)(?:\.|-)/.exec(file.slice(prefix.length));
    if (!build) continue;
    const id = build[1] + "-" + build[2].padStart(16, "0");
    const keys = builds.get(id) ?? [];
    keys.push(key);
    builds.set(id, keys);
  }
  return {
    whole: false,
    old: [...builds.keys()].sort().reverse().slice(keep).flatMap((id) => builds.get(id)!),
  };
}

type MaintenanceRow = {
  repo: string; artifact_path: string; version: string; keep_builds: number | null; snapshot_age: number | null;
};

export async function retainSnapshots(env: Env, now: number) {
  const { results } = await env.DB.prepare(
    "SELECT name, value FROM settings WHERE name IN ('retention_cursor', 'snapshot_builds', 'snapshot_days')",
  ).all<{ name: string; value: string }>();
  const flags = Object.fromEntries(results.map(({ name, value }) => [name, value]));
  const cursor: string[] = flags.retention_cursor ? JSON.parse(flags.retention_cursor) : ["", "", ""];
  const { results: page } = await env.DB.prepare(`SELECT v.repo, v.artifact_path, v.version, r.keep_builds, r.snapshot_age
    FROM versions v JOIN repos r ON r.name = v.repo
    WHERE v.version LIKE '%-SNAPSHOT' AND (v.repo, v.artifact_path, v.version) > (?, ?, ?)
    ORDER BY v.repo, v.artifact_path, v.version LIMIT 20`)
    .bind(...cursor).all<MaintenanceRow>();
  for (const item of page) {
    const stub = env.ARTIFACTS.getByName(item.repo + "/" + item.artifact_path);
    await stub.retain(item.repo, item.artifact_path, item.version,
      item.keep_builds ?? Number(flags.snapshot_builds ?? snapshotBuilds),
      item.snapshot_age ?? Number(flags.snapshot_days ?? snapshotDays), now);
  }
  const last = page.at(-1);
  const next = last ? JSON.stringify([last.repo, last.artifact_path, last.version]) : "";
  await env.DB.prepare(`INSERT INTO settings VALUES ('retention_cursor', ?)
    ON CONFLICT(name) DO UPDATE SET value = excluded.value`).bind(next).run();
}

import { sortVersions } from "./version";

export function escapeMarkup(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export async function artifactMetadata(env: Env, repo: string, path: string) {
  const { results } = await env.DB.prepare(
    "SELECT version, deployed_at FROM versions WHERE repo = ? AND artifact_path = ? ORDER BY version",
  ).bind(repo, path).all<{ version: string; deployed_at: number }>();
  if (results.length === 0) return;
  const versions = sortVersions(results);
  const latest = versions.at(-1)!.version;
  const release = versions.findLast(({ version }) => !version.endsWith("-SNAPSHOT"))?.version;
  const lastUpdated = new Date(Math.max(...results.map(({ deployed_at }) => deployed_at)))
    .toISOString().slice(0, 19).replaceAll(/\D/g, "");
  const parts = path.split("/");
  const artifactId = parts.pop()!;
  const groupId = parts.join(".");
  return `<?xml version="1.0" encoding="UTF-8"?>
<metadata>
  <groupId>${escapeMarkup(groupId)}</groupId>
  <artifactId>${escapeMarkup(artifactId)}</artifactId>
  <versioning>
    <latest>${escapeMarkup(latest)}</latest>
${release ? `    <release>${escapeMarkup(release)}</release>\n` : ""}    <versions>
${versions.map(({ version }) => `      <version>${escapeMarkup(version)}</version>`).join("\n")}
    </versions>
    <lastUpdated>${lastUpdated}</lastUpdated>
  </versioning>
</metadata>
`;
}

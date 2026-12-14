import { escapeMarkup } from "../text";
import { sortVersions } from "./version";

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

export async function snapshotMetadata(env: Env, repo: string, path: string, version: string) {
  const { results } = await env.DB.prepare(`SELECT key, uploaded_at FROM files
    WHERE repo = ? AND artifact_path = ? AND version = ? ORDER BY uploaded_at DESC, key DESC`)
    .bind(repo, path, version).all<{ key: string; uploaded_at: number }>();
  const parts = path.split("/");
  const artifact = parts.pop()!;
  const prefix = artifact + "-" + version.slice(0, -8);
  const builds = results.flatMap(({ key, uploaded_at }) => {
    const name = key.split("/").at(-1)!;
    if (!name.startsWith(prefix) || /\.(md5|sha1|sha256|sha512)$/.test(name)) return [];
    const release = /^(\d{8}\.\d{6}-\d+|SNAPSHOT)(?:-([^.]+))?\.(.+)$/.exec(name.slice(prefix.length));
    if (!release) return [];
    const [, build, classifier, extension] = release;
    const [timestamp, number] = build === "SNAPSHOT" ? ["", "0"] : build.split("-");
    return [{ timestamp, number: Number(number), classifier, extension,
      value: version.slice(0, -8) + build, uploaded_at }];
  }).sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.number - a.number);
  if (!builds.length) return;

  const updated = (time: number) => new Date(time).toISOString().slice(0, 19).replaceAll(/\D/g, "");
  const latest = builds[0];
  const lastUpdated = updated(builds.reduce((time, build) => Math.max(time, build.uploaded_at), 0));
  const shown = new Set<string>();
  const versions = builds.flatMap((build) => {
    const key = JSON.stringify([build.classifier, build.extension]);
    if (shown.has(key)) return [];
    shown.add(key);
    const classifier = build.classifier ? `<classifier>${escapeMarkup(build.classifier)}</classifier>` : "";
    return [`      <snapshotVersion>${classifier}<extension>${escapeMarkup(build.extension)}</extension><value>${escapeMarkup(build.value)}</value><updated>${updated(build.uploaded_at)}</updated></snapshotVersion>`];
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<metadata modelVersion="1.1.0">
  <groupId>${escapeMarkup(parts.join("."))}</groupId>
  <artifactId>${escapeMarkup(artifact)}</artifactId>
  <version>${escapeMarkup(version)}</version>
  <versioning>
${latest.timestamp ? `    <snapshot><timestamp>${latest.timestamp}</timestamp><buildNumber>${latest.number}</buildNumber></snapshot>\n` : ""}    <lastUpdated>${lastUpdated}</lastUpdated>
    <snapshotVersions>
${versions.join("\n")}
    </snapshotVersions>
  </versioning>
</metadata>
`;
}

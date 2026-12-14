import { pathLimit, segmentLimit } from "../config";

export const segment = /^[A-Za-z0-9._+~-]+$/;
export const checksumSuffix = /\.(md5|sha1|sha256|sha512)$/;

export function repoPath(raw: string) {
  if (!raw.startsWith("/") || raw.length > pathLimit * 3 + 2) return;
  const directory = raw.endsWith("/");
  const encoded = raw.slice(1, directory ? -1 : undefined);
  if (encoded.length === 0) return;

  const parts: string[] = [];
  for (const entry of encoded.split("/")) {
    // Split before decoding so an encoded slash never makes a new segment.
    let part: string;
    try {
      part = decodeURIComponent(entry);
    } catch {
      return;
    }
    if (!segment.test(part) || part === "." || part === ".." || part.length > segmentLimit) return;
    parts.push(part);
  }

  const key = parts.join("/");
  if (key.length > pathLimit) return;
  const [repo, ...item] = parts;
  return { repo, item, key, directory };
}

export function coordinates(item: string[]) {
  if (item.length < 4) return;
  const [version, name] = item.slice(-2);
  const artifactPath = item.slice(0, -2).join("/");
  const artifact = item.at(-3)!;
  const file = name.replace(checksumSuffix, "");
  const snapshot = version.endsWith("-SNAPSHOT");
  if (file === "maven-metadata.xml") {
    if (snapshot) return { artifactPath, version, snapshot, metadata: true };
    return;
  }
  const prefix = artifact + "-" + version;
  if (file.startsWith(prefix + ".") || file.startsWith(prefix + "-")) {
    return { artifactPath, version, snapshot, metadata: false };
  }

  if (snapshot && file.startsWith(prefix.slice(0, -8)) &&
    /^\d{8}\.\d{6}-\d+(?:\.|-)/.test(file.slice(prefix.length - 8))) {
    return { artifactPath, version, snapshot, metadata: false };
  }
}

import { name, version } from "../package.json";

export const project = { name, version };

// The free Workers body cap is 100 MB. Leave R2 headroom for the account.
export const uploadLimit = 100_000_000;
export const storageLimit = 9_000_000_000;
export const inlineChecksumLimit = 2_000_000;
export const checksumTextLimit = 1024;
export const segmentLimit = 255;
export const pathLimit = 1024;
export const directoryPageSize = 200;
export const metadataWriteInterval = 1000;
export const metadataRebuildBatch = 10;
export const tokenBytes = 32;
export const authWindow = 10 * 60_000;
export const authFailureLimit = 20;
export const authCooldown = 15 * 60_000;
export const tokenTouchInterval = 60 * 60_000;
export const setupBodyLimit = 4096;
export const publicFileAge = 31_536_000;
export const mutableFileAge = 60;

export const groupMembersLimit = 10;
export const proxyFetchLimit = 2;
// Leave room for repository lookup, auth and download counting.
export const groupSubrequestBudget = 36;
// Permission lookup, proxy RPC, upstream fetches, quota, R2 and download reads.
export const groupProxyCost = 13;
export const groupProxyEvictionCost = 2;
export const groupHostedCost = 4;
export const proxyCacheLimit = 3_000_000_000;
export const proxyMetadataAge = 30 * 60_000;
export const proxyNegativeAge = 10 * 60_000;
export const proxyTimeout = 10_000;
export const dayMs = 86_400_000;

export const proxyPresets = {
  Central: "https://repo.maven.apache.org/maven2",
  PaperMC: "https://repo.papermc.io/repository/maven-public",
  Spigot: "https://hub.spigotmc.org/nexus/content/repositories/snapshots",
  JitPack: "https://jitpack.io",
  "Sonatype snapshots": "https://central.sonatype.com/repository/maven-snapshots",
  Fabric: "https://maven.fabricmc.net",
};

export const sessionAge = 12 * 60 * 60_000;
export const apiBodyLimit = 32_768;
export const apiPageSize = 50;
export const snapshotBuilds = 10;
export const snapshotDays = 90;

export const auditDays = 90;
export const statsDays = 30;
export const flushRows = 250;
export const notifyWait = 30_000;
export const demoDailyRequests = 15_000;
export const sandboxUploadLimit = 5_000_000;
export const sandboxStorageLimit = 50_000_000;

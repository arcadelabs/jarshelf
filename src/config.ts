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
export const tokenBytes = 32;
export const authWindow = 10 * 60_000;
export const authFailureLimit = 20;
export const authCooldown = 15 * 60_000;
export const tokenTouchInterval = 60 * 60_000;
export const setupBodyLimit = 4096;
export const publicFileAge = 31_536_000;
export const mutableFileAge = 60;

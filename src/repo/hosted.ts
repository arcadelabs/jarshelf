import { deliverNotices, notifyLater } from "./deploy-notice";
import { retentionPlan } from "./retention";
import { DurableObject } from "cloudflare:workers";
import { audit } from "../audit";
import { hex } from "../auth/token";
import { checksumTextLimit, inlineChecksumLimit, metadataWriteInterval, sandboxStorageLimit, sandboxUploadLimit, storageLimit, uploadLimit } from "../config";
import { artifactMetadata, snapshotMetadata } from "../maven/metadata";
import { checksumSuffix, coordinates } from "../maven/path";
import { contentType } from "./download";

const checksumBytes: Record<string, number> = { md5: 16, sha1: 20, sha256: 32, sha512: 64 };

export function uploadSize(request: Request, limit = uploadLimit) {
  const value = request.headers.get("Content-Length");
  if (value === null) return new Response("Content-Length required", { status: 411 });
  if (!/^\d+$/.test(value)) return new Response("Invalid Content-Length", { status: 400 });
  const length = Number(value);
  if (length > limit) return new Response(`Uploads are limited to ${limit / 1_000_000} MB`, { status: 413 });
  return length;
}

function objectOptions(key: string, actor: string, immutable: boolean): R2PutOptions {
  const type = contentType(key);
  return {
    onlyIf: immutable ? { etagDoesNotMatch: "*" } : undefined,
    httpMetadata: {
      contentType: type,
      contentDisposition: type === "application/octet-stream" ? "attachment" : undefined,
    },
    customMetadata: { uploader: actor },
  };
}

function checksumValue(text: string) {
  return text.trim().split(/\s+/)[0].toLowerCase();
}

function objectMD5(object: R2Object) {
  return object.checksums.md5 ? hex(object.checksums.md5) : object.etag.toLowerCase();
}

function badDigest(error: unknown) {
  return error instanceof Error && error.message.endsWith("(10037)");
}

export class ArtifactCoordinator extends DurableObject<Env> {
  private pending = Promise.resolve<unknown>(undefined);

  fetch(request: Request) {
    return this.serialize(() => this.mutate(request));
  }

  rebuild(repo: string, artifact: string, version?: string) {
    return this.serialize(async () => {
      await this.writeMetadata(repo, artifact, version);
      if (version !== undefined) return;
      const { results } = await this.env.DB.prepare(`SELECT version FROM versions
        WHERE repo = ? AND artifact_path = ? AND version GLOB '*-SNAPSHOT'`)
        .bind(repo, artifact).all<{ version: string }>();
      for (const snapshot of results) await this.writeMetadata(repo, artifact, snapshot.version);
    });
  }

  alarm() {
    return this.flushNotices(Date.now());
  }

  flushNotices(now: number) {
    return this.serialize(() => deliverNotices(this.env, this.ctx.storage, now));
  }

  deleteVersion(repo: string, artifact: string, version: string, actor: string) {
    return this.serialize(() => this.removeVersion(repo, artifact, version, actor));
  }

  retain(repo: string, artifact: string, version: string, keep: number, days: number, now: number) {
    return this.serialize(async () => {
      const { results } = await this.env.DB.prepare(
        "SELECT key, size, uploaded_at FROM files WHERE repo = ? AND artifact_path = ? AND version = ?",
      ).bind(repo, artifact, version).all<{ key: string; size: number; uploaded_at: number }>();
      const plan = retentionPlan(results, artifact.split("/").at(-1)!, version, keep, days, now);
      if (plan.whole) return this.removeVersion(repo, artifact, version, "jarshelf");
      if (!plan.old.length) return false;

      const keys = new Set(plan.old);
      await this.env.STORAGE.delete(plan.old);
      await this.adjustQuota(repo + "/", -results.filter(({ key }) => keys.has(key)).reduce((sum, { size }) => sum + size, 0));
      await this.env.DB.batch([
        this.env.DB.prepare("DELETE FROM files WHERE key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(plan.old)),
        audit(this.env, "snapshots.retained", "jarshelf", `${repo}/${artifact}/${version}`),
      ]);
      await this.writeMetadata(repo, artifact, version);
      return true;
    });
  }

  wipeSandbox() {
    return this.serialize(async () => {
      if (this.env.DEMO_MODE !== "true") return;
      let cursor: string | undefined;
      let bytes = 0;
      do {
        const list = await this.env.STORAGE.list({ prefix: "sandbox/", cursor, limit: 1000 });
        if (list.objects.length) {
          await this.env.STORAGE.delete(list.objects.map(({ key }) => key));
          bytes += list.objects.reduce((total, object) => total + object.size, 0);
        }
        cursor = list.truncated ? list.cursor : undefined;
      } while (cursor);
      await this.env.DB.batch([
        this.env.DB.prepare("DELETE FROM versions WHERE repo = 'sandbox'"),
        this.env.DB.prepare("DELETE FROM files WHERE repo = 'sandbox'"),
        this.env.DB.prepare("DELETE FROM metadata_rebuilds WHERE repo = 'sandbox'"),
        this.env.DB.prepare("DELETE FROM snapshot_metadata_rebuilds WHERE repo = 'sandbox'"),
        audit(this.env, "sandbox.wiped", "jarshelf", "sandbox"),
      ]);
      await this.adjustQuota("sandbox/", -bytes);
    });
  }

  private async removeVersion(repo: string, artifact: string, version: string, actor: string) {
    const prefix = `${repo}/${artifact}/${version}/`;
    const { results } = await this.env.DB.prepare(
      "SELECT key, size FROM files WHERE repo = ? AND artifact_path = ? AND version = ?",
    ).bind(repo, artifact, version).all<{ key: string; size: number }>();
    const files = results.filter((file) => file.key.startsWith(prefix));
    if (!files.length) return false;
    const deleteBatch = 1000;
    for (let i = 0; i < files.length; i += deleteBatch) {
      await this.env.STORAGE.delete(files.slice(i, i + deleteBatch).map(({ key }) => key));
    }
    await this.adjustQuota(prefix, -files.reduce((bytes, file) => bytes + file.size, 0));
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM files WHERE repo = ? AND artifact_path = ? AND version = ?")
        .bind(repo, artifact, version),
      this.env.DB.prepare("DELETE FROM versions WHERE repo = ? AND artifact_path = ? AND version = ?")
        .bind(repo, artifact, version),
      audit(this.env, "version.deleted", actor, prefix.slice(0, -1)),
    ]);
    await this.writeMetadata(repo, artifact);
    if (version.endsWith("-SNAPSHOT")) await this.writeMetadata(repo, artifact, version);
    return true;
  }

  private serialize<T>(work: () => Promise<T>) {
    const operation = this.pending.then(work);
    this.pending = operation.catch(() => undefined);
    return operation;
  }

  private async cap() {
    const cap = await this.env.DB.prepare("SELECT value FROM settings WHERE name = 'storage_limit'")
      .first<string>("value");
    return cap === null ? storageLimit : Number(cap);
  }

  private quota() {
    return this.env.COUNTERS.getByName("quota");
  }

  private sandbox(key: string) {
    return this.env.DEMO_MODE === "true" && key.startsWith("sandbox/");
  }

  private async adjustQuota(key: string, bytes: number) {
    if (!bytes) return;
    await this.quota().adjust(bytes);
    if (this.sandbox(key)) await this.env.COUNTERS.getByName("sandbox-quota").adjust(bytes);
  }

  private async storedWrite(
    key: string, body: string | ReadableStream | null, size: number, actor: string, immutable: boolean,
    old: R2Object | null, sha1?: string,
  ) {
    if (immutable && old) return null;
    const delta = size - (old?.size ?? 0);
    const reserved = Math.max(0, delta);
    const quota = this.quota();
    if (!await quota.reserve(reserved, await this.cap())) return undefined;
    if (this.sandbox(key) && !await this.env.COUNTERS.getByName("sandbox-quota").reserve(reserved, sandboxStorageLimit)) {
      await quota.adjust(-reserved);
      return undefined;
    }
    let object: R2Object | null;
    try {
      object = await this.env.STORAGE.put(key, body, { ...objectOptions(key, actor, immutable), sha1 });
    } catch (error) {
      await this.adjustQuota(key, -reserved);
      throw error;
    }
    const adjustment = object ? object.size - (old?.size ?? 0) - reserved : -reserved;
    await this.adjustQuota(key, adjustment);
    return object && { object, old };
  }

  private async checkSHA1(key: string, expected: string) {
    const source = await this.env.STORAGE.get(key);
    if (!source) return;
    if (source.checksums.sha1 || source.size <= inlineChecksumLimit) {
      const stored = source.checksums.sha1;
      if (stored) await source.body.cancel();
      const digest = stored ?? await crypto.subtle.digest("SHA-1", await source.arrayBuffer());
      return hex(digest) === expected ? undefined : 400;
    }

    // Let R2 hash large files without rewriting the published object.
    const quota = this.quota();
    if (!await quota.reserve(source.size, await this.cap())) {
      await source.body.cancel();
      return 507;
    }
    const scratch = "/sha1/" + crypto.randomUUID();
    try {
      await this.env.STORAGE.put(scratch, source.body, { sha1: expected });
    } catch (error) {
      await quota.adjust(-source.size);
      if (badDigest(error)) return 400;
      throw error;
    }
    await this.env.STORAGE.delete(scratch);
    await quota.adjust(-source.size);
  }

  private async mutate(request: Request) {
    const key = new URL(request.url).pathname.slice(1);
    const [repo, ...item] = key.split("/");
    const coords = coordinates(item);
    const actor = request.headers.get("X-Jarshelf-Actor");
    if (!actor) return new Response("Authentication required", { status: 401 });
    const name = item.at(-1)!;
    const checksum = checksumSuffix.exec(name)?.[1];
    const plainKey = checksum ? key.slice(0, -(checksum.length + 1)) : key;
    const metadata = name.replace(checksumSuffix, "") === "maven-metadata.xml";

    if (request.method === "DELETE") {
      const found = await this.remove(key, repo, actor, coords, "delete");
      return new Response(null, { status: found ? 204 : 404 });
    }

    const length = uploadSize(request, this.sandbox(key) ? sandboxUploadLimit : uploadLimit);
    if (length instanceof Response) return length;
    if (metadata && coords) {
      await audit(this.env, "metadata.accepted", actor, key).run();
      return new Response(null, { status: 201 });
    }
    if (metadata) {
      const path = item.slice(0, -1).join("/");
      const indexed = await this.env.DB.prepare(
        "SELECT 1 FROM versions WHERE repo = ? AND artifact_path = ? LIMIT 1",
      ).bind(repo, path).first();
      if (indexed) {
        await audit(this.env, "metadata.accepted", actor, key).run();
        return new Response(null, { status: 201 });
      }
    }

    const immutable = !metadata && coords?.snapshot === false;
    let body: string | ReadableStream | null = request.body;
    if (checksum) {
      if (length > checksumTextLimit) return new Response("Checksum file is too large", { status: 413 });
      body = await request.text();
      if (!new RegExp(`^[a-f0-9]{${checksumBytes[checksum] * 2}}$`).test(checksumValue(body))) {
        return new Response("Invalid checksum", { status: 400 });
      }
    }

    if (checksum === "sha1") {
      const status = await this.checkSHA1(plainKey, checksumValue(body as string));
      if (status === 400) {
        await audit(this.env, "checksum.mismatch", actor, key).run();
        return new Response("SHA1 doesn't match the uploaded file", { status });
      }
      if (status === 507) {
        await audit(this.env, "quota.exceeded", actor, key).run();
        return new Response("Repository storage limit reached", { status });
      }
    }

    const previous = await this.env.STORAGE.head(key);
    let sha1: string | undefined;
    if (!checksum && !previous) {
      const sidecar = await this.env.STORAGE.get(key + ".sha1");
      if (sidecar && sidecar.size <= checksumTextLimit) {
        const candidate = checksumValue(await sidecar.text());
        if (/^[a-f0-9]{40}$/.test(candidate)) sha1 = candidate;
      } else await sidecar?.body.cancel();
    }
    let result;
    try {
      result = await this.storedWrite(key, body, length, actor, immutable, previous, sha1);
    } catch (error) {
      if (!sha1 || !badDigest(error)) throw error;
      await this.remove(key + ".sha1", repo, actor, coords, "checksum.mismatch");
      return new Response("SHA1 doesn't match the uploaded file", { status: 400 });
    }
    if (result === null) return new Response("Release file already exists", { status: 409 });
    if (!result) {
      await audit(this.env, "quota.exceeded", actor, key).run();
      return new Response("Repository storage limit reached", { status: 507 });
    }

    const { object, old } = result;
    if (!checksum && old && old.etag !== object.etag) {
      await this.clearSidecars(key);
    }

    if (checksum === "md5") {
      const source = await this.env.STORAGE.head(plainKey);
      if (source && objectMD5(source) !== checksumValue(body as string)) {
        await this.remove(plainKey, repo, actor, coords, "checksum.mismatch");
        return new Response("MD5 doesn't match the uploaded file", { status: 400 });
      }
    } else if (!checksum) {
      const sidecar = await this.env.STORAGE.get(key + ".md5");
      if (sidecar && sidecar.size <= checksumTextLimit && objectMD5(object) !== checksumValue(await sidecar.text())) {
        await this.remove(key, repo, actor, coords, "checksum.mismatch");
        return new Response("MD5 doesn't match the uploaded file", { status: 400 });
      }
    }

    const statements = [
      this.env.DB.prepare(`INSERT INTO files (key, repo, artifact_path, version, size, uploaded_at, uploader)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET size = excluded.size,
        uploaded_at = excluded.uploaded_at, uploader = excluded.uploader`)
        .bind(key, repo, coords?.artifactPath ?? null, coords?.version ?? null, object.size, Date.now(), actor),
      audit(this.env, "deploy", actor, key),
    ];
    if (coords && !checksum && !metadata) {
      statements.push(this.env.DB.prepare("INSERT OR IGNORE INTO versions VALUES (?, ?, ?, ?)")
        .bind(repo, coords.artifactPath, coords.version, Date.now()));
      statements.push(this.env.DB.prepare(`INSERT OR IGNORE INTO metadata_rebuilds
        SELECT ?, ?, ? WHERE changes() > 0`).bind(repo, coords.artifactPath, Date.now()));
      if (coords.snapshot) statements.push(this.env.DB.prepare(
        "INSERT OR IGNORE INTO snapshot_metadata_rebuilds VALUES (?, ?, ?, ?)",
      ).bind(repo, coords.artifactPath, coords.version, Date.now()));
    }
    const results = await this.env.DB.batch(statements);
    if (coords && results[2]?.meta.changes) await this.writeMetadata(repo, coords.artifactPath);
    if (coords?.snapshot && !checksum && !metadata) await this.writeMetadata(repo, coords.artifactPath, coords.version);
    await notifyLater(this.env, this.ctx.storage, repo, item, actor, object.size,
      request.headers.get("X-Jarshelf-Origin") ?? new URL(request.url).origin);
    return new Response(null, { status: 201 });
  }

  private async remove(
    key: string, repo: string, actor: string, coords: ReturnType<typeof coordinates>, action: string,
  ) {
    const keys = [key];
    if (!checksumSuffix.test(key)) {
      keys.push(...Object.keys(checksumBytes).map((name) => key + "." + name));
    }
    const objects = await Promise.all(keys.map((key) => this.env.STORAGE.head(key)));
    if (objects.every((object) => !object) && action === "delete") return false;
    await this.env.STORAGE.delete(keys);
    const freed = objects.reduce((sum, entry) => sum + (entry?.size ?? 0), 0);
    await this.adjustQuota(key, -freed);

    const statements = [
      ...keys.map((key) => this.env.DB.prepare("DELETE FROM files WHERE key = ?").bind(key)),
      audit(this.env, action, actor, key),
    ];
    if (coords && !coords.metadata) {
      statements.push(this.env.DB.prepare(`DELETE FROM versions
        WHERE repo = ? AND artifact_path = ? AND version = ?
        AND NOT EXISTS (SELECT 1 FROM files WHERE repo = ? AND artifact_path = ? AND version = ?
          AND key NOT GLOB '*.md5' AND key NOT GLOB '*.sha1' AND key NOT GLOB '*.sha256'
          AND key NOT GLOB '*.sha512' AND key NOT GLOB '*/maven-metadata.xml')`)
        .bind(repo, coords.artifactPath, coords.version, repo, coords.artifactPath, coords.version));
    }
    const results = await this.env.DB.batch(statements);
    if (coords && !coords.metadata && results.at(-1)?.meta.changes) {
      await this.writeMetadata(repo, coords.artifactPath);
    }
    if (coords?.snapshot && !coords.metadata && !checksumSuffix.test(key)) {
      await this.writeMetadata(repo, coords.artifactPath, coords.version);
    }
    return true;
  }

  private async clearSidecars(key: string) {
    const keys = Object.keys(checksumBytes).map((name) => key + "." + name);
    const sidecars = await Promise.all(keys.map((name) => this.env.STORAGE.head(name)));
    const present = sidecars.filter((object) => object !== null);
    if (!present.length) return;
    await this.env.STORAGE.delete(present.map((object) => object.key));
    const freed = present.reduce((sum, entry) => sum + entry.size, 0);
    await this.adjustQuota(key, -freed);
    await this.env.DB.batch(present.map(({ key }) =>
      this.env.DB.prepare("DELETE FROM files WHERE key = ?").bind(key),
    ));
  }

  private async writeMetadata(repo: string, path: string, version?: string) {
    const key = `${repo}/${path}/${version ? version + "/" : ""}maven-metadata.xml`;
    const xml = version ? await snapshotMetadata(this.env, repo, path, version) : await artifactMetadata(this.env, repo, path);
    const old = await this.env.STORAGE.head(key);
    const clockKey = version ? "metadataWrittenAt:" + key : "metadataWrittenAt";
    const previousWrite = await this.ctx.storage.get<number>(clockKey) ?? 0;
    const delay = previousWrite + metadataWriteInterval - Date.now();
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));

    if (old?.customMetadata?.uploader !== "jarshelf") await this.clearSidecars(key);
    if (xml === undefined && old) {
      await this.env.STORAGE.delete(key);
      await this.adjustQuota(key, -old.size);
    } else if (xml !== undefined) {
      const result = await this.storedWrite(key, xml, new TextEncoder().encode(xml).length, "jarshelf", false, old);
      if (!result) {
        await audit(this.env, "quota.exceeded", "jarshelf", key).run();
        throw new Error("Storage quota rejected metadata rebuild");
      }
    }
    await this.ctx.storage.put(clockKey, Date.now());
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM files WHERE key = ?").bind(key),
      version
        ? this.env.DB.prepare("DELETE FROM snapshot_metadata_rebuilds WHERE repo = ? AND artifact_path = ? AND version = ?").bind(repo, path, version)
        : this.env.DB.prepare("DELETE FROM metadata_rebuilds WHERE repo = ? AND artifact_path = ?").bind(repo, path),
      audit(this.env, "metadata.rebuilt", "jarshelf", key),
    ]);
  }
}

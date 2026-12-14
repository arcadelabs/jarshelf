import { demoToken, seedDemo } from "./demo";
import { countDownload, flushCounts } from "./statistics";
import { DurableObject } from "cloudflare:workers";
import { fillProxy } from "./proxy";
import type { ProxyRepo } from "./proxy";
import { authCooldown, authFailureLimit, authWindow, dayMs, demoDailyRequests, proxyCacheLimit } from "../config";

export class Counters extends DurableObject<Env> {
  private failures = 0;
  private windowEnds = 0;
  private blockedUntil = 0;

  retryAfter(now = Date.now()) {
    return Math.max(0, Math.ceil((this.blockedUntil - now) / 1000));
  }

  failAuth(now = Date.now()) {
    if (now < this.blockedUntil) return { sample: false, retry: this.retryAfter(now) };
    if (now >= this.windowEnds) {
      this.failures = 0;
      this.windowEnds = now + authWindow;
    }
    this.failures++;
    if (this.failures >= authFailureLimit) this.blockedUntil = now + authCooldown;
    return { sample: this.failures === 1, retry: this.retryAfter(now) };
  }

  reserve(bytes: number, cap: number, proxy = false) {
    return this.ctx.storage.transactionSync(() => {
      const used = this.used();
      if (used + bytes > cap) return false;
      if (proxy && !this.reserveProxy(bytes)) return false;
      this.setUsed(used + bytes);
      return true;
    });
  }

  adjust(bytes: number, proxy = false) {
    this.ctx.storage.transactionSync(() => {
      if (proxy) this.reserveProxy(bytes);
      this.setUsed(Math.max(0, this.used() + bytes));
    });
  }

  private reserveProxy(bytes: number) {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS proxy_usage (id INTEGER PRIMARY KEY, bytes INTEGER NOT NULL)");
    const used = sql.exec<{ bytes: number }>("SELECT bytes FROM proxy_usage WHERE id = 1").toArray()[0]?.bytes ?? 0;
    if (bytes > 0 && used + bytes > proxyCacheLimit) return false;
    sql.exec("INSERT OR REPLACE INTO proxy_usage VALUES (1, ?)", Math.max(0, used + bytes));
    return true;
  }

  private seeding: Promise<boolean> | undefined;

  async seed(origin: string) {
    if (await this.ctx.storage.get<boolean>("seeded")) return true;
    if (!demoToken(this.env)) return false;
    if (!this.seeding) {
      this.seeding = seedDemo(this.env, origin).then(async (result) => {
        if (result) await this.ctx.storage.put("seeded", true);
        return result;
      }).finally(() => { this.seeding = undefined; });
    }
    return this.seeding;
  }

  countDemo(time: number) {
    const day = Math.floor(time / dayMs);
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const count = this.demoRequestsToday(time);
      if (count >= demoDailyRequests) return false;
      sql.exec("DELETE FROM daily WHERE day < ?", day);
      sql.exec(`INSERT INTO daily VALUES (?, 1)
        ON CONFLICT(day) DO UPDATE SET requests = requests + 1`, day);
      return true;
    });
  }

  demoRequestsToday(time: number) {
    const day = Math.floor(time / dayMs);
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS daily (day INTEGER PRIMARY KEY, requests INTEGER NOT NULL)");
    return sql.exec<{ requests: number }>("SELECT requests FROM daily WHERE day = ?", day).toArray()[0]?.requests ?? 0;
  }

  private flushing: Promise<number> | undefined;

  async download(repo: string, artifact: string, version: string, time: number) {
    const key = JSON.stringify([repo, artifact, version, Math.floor(time / dayMs)]);
    countDownload(this.ctx.storage, key);
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null) await this.ctx.storage.setAlarm((Math.floor(time / 3_600_000) + 1) * 3_600_000);
  }

  flushDownloads() {
    if (!this.flushing) {
      this.flushing = flushCounts(this.env, this.ctx.storage).finally(() => { this.flushing = undefined; });
    }
    return this.flushing;
  }

  async alarm() {
    const remaining = await this.flushDownloads();
    if (remaining) await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  async recount() {
    const carry = await this.ctx.storage.get<{ cursor: string; total: number }>("storageScan");
    const list = await this.env.STORAGE.list({ cursor: carry?.cursor, limit: 1000 });
    const bytes = (carry?.total ?? 0) + list.objects.reduce((sum, item) => sum + item.size, 0);
    if (list.truncated) {
      await this.ctx.storage.put("storageScan", { cursor: list.cursor, total: bytes });
    } else {
      this.ctx.storage.transactionSync(() => this.setUsed(Math.max(this.used(), bytes)));
      await this.ctx.storage.delete("storageScan");
    }
  }

  private pendingProxy = Promise.resolve<unknown>(undefined);

  proxy(repo: ProxyRepo, item: string[], budget: number) {
    const operation = this.pendingProxy.then(() => fillProxy(this.env, this.ctx.storage.sql, repo, item, budget));
    this.pendingProxy = operation.catch(() => undefined);
    return operation;
  }

  storageUsed() {
    return this.used();
  }

  private used() {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS quota (id INTEGER PRIMARY KEY, bytes INTEGER NOT NULL)");
    return this.ctx.storage.sql.exec<{ bytes: number }>("SELECT bytes FROM quota WHERE id = 1")
      .toArray()[0]?.bytes ?? 0;
  }

  private setUsed(bytes: number) {
    this.ctx.storage.sql.exec(
      "INSERT INTO quota VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET bytes = excluded.bytes", bytes,
    );
  }
}

import { DurableObject } from "cloudflare:workers";
import { fillProxy } from "./proxy";
import type { ProxyRepo } from "./proxy";
import { authCooldown, authFailureLimit, authWindow } from "../config";

export class Counters extends DurableObject<Env> {
  private failures = 0;
  private windowEnds = 0;
  private blockedUntil = 0;

  retryAfter() {
    return Math.max(0, Math.ceil((this.blockedUntil - Date.now()) / 1000));
  }

  failAuth() {
    const now = Date.now();
    if (now < this.blockedUntil) return { sample: false, retry: this.retryAfter() };
    if (now >= this.windowEnds) {
      this.failures = 0;
      this.windowEnds = now + authWindow;
    }
    this.failures++;
    if (this.failures >= authFailureLimit) this.blockedUntil = now + authCooldown;
    return { sample: this.failures === 1, retry: this.retryAfter() };
  }

  reserve(bytes: number, cap: number) {
    return this.ctx.storage.transactionSync(() => {
      const used = this.used();
      if (used + bytes > cap) return false;
      this.setUsed(used + bytes);
      return true;
    });
  }

  adjust(bytes: number) {
    this.ctx.storage.transactionSync(() => {
      this.setUsed(Math.max(0, this.used() + bytes));
    });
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

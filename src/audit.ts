export function audit(env: Env, action: string, actor?: string, target?: string) {
  return env.DB.prepare("INSERT INTO audit (at, action, actor, target) VALUES (?, ?, ?, ?)")
    .bind(Date.now(), action, actor ?? null, target ?? null);
}

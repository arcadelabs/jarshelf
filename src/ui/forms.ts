import { escapeMarkup as esc } from "../text";
import { proxyPresets } from "../config";
import { button, field, form, select, textarea } from "./components";
import type { Repo, TokenRow } from "./views";

export function grantRow(repo = "", prefix = "", access = "read") {
  return `<div class="grant-row">
${field("Repository", "grant-repo", repo, 'required list="repo-names"')}
${field("Path prefix", "grant-prefix", prefix)}
${select("Access", "grant-access", ["read", "write", "manage"], access)}
<button type="button" class="mini danger" data-action="remove-grant">Remove</button>
</div>`;
}

export function tokenForm(repos: Repo[], token?: TokenRow) {
  const expires = token?.expires_at ? dateInput(token.expires_at) : "";
  const name = field("Token name", "name", token?.name, token ? "readonly" : 'required pattern="[A-Za-z0-9._\\-]+" maxlength="64"');
  const expiry = field("Expires", "expires", expires, 'type="datetime-local"');
  const admin = `<label class="picker"><span><input type="checkbox" name="admin"${token?.admin ? " checked" : ""}> Administrator</span></label>`;
  const grants = `<fieldset class="grant-set"><legend>Permissions</legend><div data-grants>${token?.grants.map((grant) =>
    grantRow(grant.repo, grant.path_prefix, grant.access)).join("") ?? ""}</div>
<datalist id="repo-names">${repos.map((repo) => `<option value="${esc(repo.name)}"></option>`).join("")}</datalist>
${button("Add permission", "add-grant", false, "plus")}</fieldset>`;
  return form(token ? "tokens/update" : "tokens/create", name + expiry + admin + grants,
    token ? "Save token" : "Create token");
}

function dateInput(timestamp: number) {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function tokenInput(fields: FormData) {
  const paths = fields.getAll("grant-prefix").map(String);
  const access = fields.getAll("grant-access").map(String);
  const expiry = String(fields.get("expires") || "");
  return {
    name: fields.get("name"), admin: fields.has("admin"), expires_at: expiry ? new Date(expiry).getTime() : null,
    grants: fields.getAll("grant-repo").map((repo, i) => ({
      repo, path_prefix: paths[i].trim().replace(/^\/+|\/+$/g, ""), access: access[i],
    })),
  };
}

export function repositoryForm(repos: Repo[], existing?: Repo) {
  const choices = ["hosted", "proxy", "group"];
  const name = field("Name", "name", existing?.name, existing ? "readonly" : 'required pattern="[a-z][a-z0-9\\-]*" maxlength="63"');
  const type = existing
    ? field("Type", "kind", existing.kind, "readonly")
    : select("Type", "kind", choices, "hosted");
  const policy = select("Version policy", "policy", ["mixed", "release", "snapshot"], existing?.policy ?? "mixed");
  const visibility = select("Visibility", "visibility", ["public", "private"], existing?.public === false ? "private" : "public");
  const proxy = `<div class="form" data-kind="proxy"${existing?.kind !== "proxy" ? " hidden" : ""}>
${select("Upstream preset", "preset", ["Custom", ...Object.keys(proxyPresets)], "Custom")}
${field("HTTPS upstream URL", "upstream", existing?.upstream_url ?? "", 'type="url"')}
${field("Upstream secret name", "secret", existing?.upstream_secret ?? "", 'placeholder="UPSTREAM_NAME"')}
${textarea("Allowed group prefixes, one per line", "allow", existing?.allow_groups ? JSON.parse(existing.allow_groups).join("\n") : "")}
${textarea("Blocked group prefixes, one per line", "block", existing?.block_groups ? JSON.parse(existing.block_groups).join("\n") : "")}
${field("Metadata TTL in minutes", "metadata-ttl", existing?.metadata_ttl ? String(existing.metadata_ttl / 60_000) : "", 'type="number" min="0" max="1440" step="any" placeholder="30"')}
${field("Negative TTL in minutes", "negative-ttl", existing?.negative_ttl ? String(existing.negative_ttl / 60_000) : "", 'type="number" min="0" max="1440" step="any" placeholder="10"')}
${field("Cache limit in bytes", "cap", existing?.cache_limit ? String(existing.cache_limit) : "", 'type="number" min="1" placeholder="3000000000"')}</div>`;
  const members = repos.filter((repo) => repo.kind !== "group").map((repo) => repo.name).join(", ");
  const group = `<div class="form" data-kind="group"${existing?.kind !== "group" ? " hidden" : ""}>
${textarea("Members in lookup order, one per line", "members", existing?.members.join("\n") ?? "")}
<p class="hint">Available: ${esc(members)}</p></div>`;
  const hosted = `<div class="form" data-kind="hosted"${existing && existing.kind !== "hosted" ? " hidden" : ""}>
${field("Snapshot builds to keep", "keep-builds", existing?.keep_builds ? String(existing.keep_builds) : "", 'type="number" min="1" max="100" placeholder="Use default"')}
${field("Snapshot age in days", "snapshot-age", existing?.snapshot_age ? String(existing.snapshot_age) : "", 'type="number" min="1" max="3650" placeholder="Use default"')}
<label><input type="checkbox" name="notify"${existing?.notify === 0 ? "" : " checked"}> Deploy notifications</label>
<label><input type="checkbox" name="notify-snapshots"${existing?.notify_snapshots ? " checked" : ""}> Notify on snapshots</label></div>`;
  return form(existing ? "repositories/update" : "repositories/create", name + type + policy + visibility + hosted + proxy + group,
    existing ? "Save repository" : "Create repository");
}

export function repositoryInput(fields: FormData) {
  const lines = (field: string) => String(fields.get(field) || "").split("\n").map((line) => line.trim()).filter(Boolean);
  const value = (field: string) => String(fields.get(field) || "").trim();
  const numeric = (field: string, factor = 1) => value(field) === "" ? null : Math.round(Number(value(field)) * factor);
  return {
    name: fields.get("name"), kind: fields.get("kind"), policy: fields.get("policy"),
    public: fields.get("visibility") === "public", upstream_url: value("upstream"), upstream_secret: value("secret") || null,
    allow_groups: lines("allow"), block_groups: lines("block"), cache_limit: numeric("cap"),
    keep_builds: numeric("keep-builds"), snapshot_age: numeric("snapshot-age"),
    notify: fields.has("notify"), notify_snapshots: fields.has("notify-snapshots"),
    metadata_ttl: numeric("metadata-ttl", 60_000), negative_ttl: numeric("negative-ttl", 60_000), members: lines("members"),
  };
}

import { escapeMarkup as esc } from "../text";
import { api, assetPath, hash, query } from "./client";
import { breakable, button, copy, date, empty, field, fit, form, number, panel, size, title } from "./components";
import { barcode, contents, crates, deploys, rack, type Upload } from "./shelf";
import { snippets, type Dependency } from "./snippets";

export type Viewer = { name: string | null; admin: boolean };
export type Repo = {
  name: string; public: boolean; policy: string; kind: "hosted" | "proxy" | "group";
  bytes: number; members: string[]; upstream_url?: string; upstream_secret?: string;
  allow_groups?: string; block_groups?: string; metadata_ttl?: number; negative_ttl?: number; cache_limit?: number;
  keep_builds?: number; snapshot_age?: number; notify?: number; notify_snapshots?: number;
};
export type TokenRow = {
  name: string; admin: number; expires_at: number | null; revoked_at: number | null;
  last_used_at: number | null; grants: { repo: string; path_prefix: string; access: string }[];
};

export const artifactHref = (repo: string, path: string) => hash("artifact", repo, path);

function tiles(repos: Repo[]) {
  return repos.length ? `<div class="tiles">${repos.map((repo) => `
<a class="tile rv" href="${hash("browse", repo.name)}"><span class="band ${esc(repo.kind)}"><span>${esc(repo.kind)}</span><span>${repo.public ? "Public" : "Private"}</span></span>
<span class="tile-name${fit(repo.name)}">${breakable(repo.name)}</span>
<span class="tile-foot">${barcode(repo.name)}<span class="num">${repo.kind === "group" ? `${number(repo.members.length)} ${repo.members.length === 1 ? "repo" : "repos"}` : esc(size(repo.bytes))}</span></span></a>`).join("")}</div>` :
    empty("No repositories to show.");
}

function publishGuide(repos: Repo[]) {
  const hosted = repos.filter((item) => item.kind === "hosted");
  const releases = hosted.filter((item) => item.policy !== "snapshots");
  const repo = releases.find((item) => item.public) ?? releases[0] ?? hosted[0];
  if (!repo) return empty("No deploys yet.");
  const snippet = `publishing {
  repositories {
    maven {
      url = uri("${location.origin}/${repo.name}")
      credentials {
        username = System.getenv("JARSHELF_USER")
        password = System.getenv("JARSHELF_SECRET")
      }
    }
  }
}`;
  return `<div class="stack"><p class="lede">No deploys yet. Add the maven-publish plugin and this to build.gradle.kts, then run <code>./gradlew publish</code>.</p>
<pre class="raw">${esc(snippet)}</pre><div class="wrap">${copy(snippet, "Copy snippet")}</div>
<p class="hint">A token looks like name:secret. The name is the user and the rest is the secret.</p></div>`;
}

export async function overviewView() {
  const data = await api<{
    artifacts: number; used: number; cap: number; storageTotal: boolean; repos: Repo[];
    requestBudget: { used: number; cap: number } | null; recent: Upload[];
  }>("overview");
  const items = deploys(data.recent);
  const stat = (label: string, value: number) =>
    `<div class="st"><div class="lab">${label}</div><div class="v big${value > 999 ? " long" : ""} num" data-count="${value}">${number(value)}</div></div>`;
  const storage = data.storageTotal ? "Storage used" : "Public storage";
  const budget = data.requestBudget;
  const requests = budget ? panel("Request budget today", `<div class="st">
<div class="v num">${number(budget.used)} of ${number(budget.cap)}</div>
<progress value="${budget.used}" max="${budget.cap}" aria-label="Demo requests today"></progress>
<div class="k">Demo requests used. Resets at midnight UTC.</div></div>`, "c5") : "";
  const recent = items.length ? `<ul class="ships">${items.slice(0, 6).map((item) => `
<li><a href="${artifactHref(item.repo, item.path)}?v=${encodeURIComponent(item.version)}"><span class="linkid">${breakable(item.name)}</span> ${esc(item.version)}</a>
<span class="k">${[item.repo, item.uploader ?? "", contents(item), date(item.at)].filter(Boolean).map((part) => `<span>${esc(part)}</span>`).join("")}</span></li>`).join("")}</ul>` :
    publishGuide(data.repos);
  return `<div class="hero rv"><div class="hero-side">${title("Overview")}<div class="stats">
${stat(data.artifacts === 1 ? "Artifact" : "Artifacts", data.artifacts)}${stat(data.repos.length === 1 ? "Repository" : "Repositories", data.repos.length)}
<div class="st all"><div class="lab">${storage}</div><div class="v num">${esc(size(data.used))}</div>${crates(data.used, data.cap, storage)}</div></div></div>${rack(items)}</div>
<div class="bento">${panel("Repositories", tiles(data.repos), "c7")}${panel(items.length ? "Recent deploys" : "Publish something", recent, "c5")}${requests}</div>`;
}

export async function browseView(repo: string | undefined, path: string) {
  const { repos } = await api<{ repos: Repo[] }>("repositories");
  if (!repo) {
    const suggested = repos.find((item) => item.public && item.kind === "group") ?? repos.find((item) => item.public) ?? repos[0];
    return title("Browse") + (suggested ? shelfWithUse(repos, suggested) : tiles(repos));
  }
  const selected = repos.find((item) => item.name === repo);
  const breadcrumb = `<nav class="crumb" aria-label="Repository path"><a href="#/browse">Browse</a><span>/</span>
<a href="${hash("browse", repo)}">${esc(repo)}</a>${path.split("/").filter(Boolean).map((part, index, all) =>
    `<span>/</span><a href="${hash("browse", repo, all.slice(0, index + 1).join("/"))}">${esc(part)}</a>`).join("")}</nav>`;
  if (selected?.kind === "group") {
    return breadcrumb + title(repo) + shelfWithUse(repos.filter((item) => selected.members.includes(item.name)), selected);
  }
  const data = await listFolder(repo, path);
  const name = path.split("/").at(-1) || repo;
  const use = snippets({ name: repo, public: selected?.public ?? false }, data.artifact ? coordinates(data.artifact.path, data.artifact.version) : undefined);
  return breadcrumb + title(name) + `<div class="bento">${panel("Files", `<div data-file-table>${fileTable(repo, path, data)}</div>`, "c7")}
${panel("Use " + (data.artifact?.version ?? repo), use, "c5")}</div>`;
}

function shelfWithUse(repos: Repo[], suggested: Repo) {
  return `<div class="bento">${panel("Repositories", tiles(repos), "c7")}${panel("Use " + suggested.name, snippets(suggested), "c5")}</div>`;
}

function coordinates(path: string, version: string): Dependency {
  const group = path.split("/");
  const artifact = group.pop()!;
  return { group: group.join("."), artifact, version };
}

type Folder = {
  folders: string[]; files: { name: string; size: number; uploaded: number }[]; next: string | null;
  artifact: { path: string; version: string } | null;
};

const listFolder = (repo: string, path: string, cursor = "") => api<Folder>("browse?" + query({ repo, path, cursor }));

export async function browseFiles(repo: string, path: string, cursor: string) {
  return fileTable(repo, path, await listFolder(repo, path, cursor));
}

function fileTable(repo: string, path: string, data: Folder) {
  const child = (name: string) => [path, name].filter(Boolean).join("/");
  const folders = data.folders.map((name) => `<tr><td><a class="click-name linkid" href="${hash("browse", repo, child(name))}">${esc(name)}/</a></td>
<td class="r">Folder</td><td class="r hm"></td></tr>`);
  const files = data.files.map((file) => `<tr><td><button class="click-name linkid" data-action="file" data-repo="${esc(repo)}" data-path="${esc(child(file.name))}">${esc(file.name)}</button></td>
<td class="r num">${esc(size(file.size))}</td><td class="r hm">${esc(date(file.uploaded))}</td></tr>`);
  return folders.length || files.length ?
    `<table class="tbl dev-tbl"><thead><tr><th class="wide-col" scope="col">Name</th><th class="r" scope="col">Size</th><th class="r hm" scope="col">Uploaded</th></tr></thead><tbody>${folders.concat(files).join("")}</tbody></table>
${data.next ? `<button class="expand" data-action="browse-more" data-repo="${esc(repo)}" data-path="${esc(path)}" data-cursor="${esc(data.next)}">Next page</button>` : ""}` :
    empty("No files in this folder.");
}

export async function fileView(repo: string, path: string) {
  const data = await api<{ size: number; at: number; uploader: string | null; checksums: Record<string, string> }>(
    "file?" + query({ repo, path }),
  );
  const url = location.origin + "/" + assetPath(repo + "/" + path);
  return `<div class="stack">
<dl class="details"><dt>Size</dt><dd>${esc(size(data.size))}</dd><dt>Uploaded</dt><dd>${esc(date(data.at))}</dd>
<dt>Uploader</dt><dd>${esc(data.uploader ?? "Unavailable")}</dd></dl>
<div class="wrap"><a class="mini" href="${esc(url)}">Download</a>${copy(url, "Copy URL")}</div>
<h3 class="section-h">Checksums</h3>
<dl class="details">${Object.entries(data.checksums).map(([label, value]) =>
    `<dt>${esc(label)}</dt><dd><code>${esc(value)}</code></dd>`).join("")}</dl></div>`;
}

export async function artifactView(repo: string, path: string, chosen: string | null) {
  const data = await api<{
    versions: { version: string; deployed_at: number }[]; canManage: boolean; public: boolean; admin: boolean;
    stats: { totals: Record<string, number>; daily: number[] };
  }>("artifact?" + query({ repo, path }));
  const selected = data.versions.find((row) => row.version === chosen)?.version ?? data.versions[0].version;
  const dependency = coordinates(path, selected);
  const badge = location.origin + "/api/badge/latest/" + assetPath(repo + "/" + path);
  const versions = `<table class="tbl ver-tbl"><thead><tr><th scope="col">Version</th><th scope="col">Downloads</th><th scope="col" class="r">Actions</th></tr></thead>
<tbody>${data.versions.map((row) => `<tr><td><a class="click-name linkid" href="${artifactHref(repo, path)}?v=${encodeURIComponent(row.version)}"${row.version === selected ? ' aria-current="true"' : ""}>${esc(row.version)}</a></td>
<td>${number(data.stats.totals[row.version] ?? 0)}</td><td class="r"><a class="mini" href="${hash("browse", repo, path + "/" + row.version)}">Files</a>
${data.canManage ? `<button class="mini danger" data-action="delete-version" data-repo="${esc(repo)}" data-path="${esc(path)}" data-version="${esc(row.version)}">Delete<span class="sr"> ${esc(row.version)}</span></button>` : ""}</td></tr>`).join("")}</tbody></table>`;
  return `<nav class="crumb" aria-label="Repository path"><a href="#/browse">Browse</a><span>/</span><a href="${hash("browse", repo)}">${esc(repo)}</a></nav>
${title(dependency.artifact)}<p class="lede">${esc(dependency.group)}</p>
<div class="bento">${panel("Versions", versions, "c7", data.admin ? `<button class="mini" data-action="rebuild" data-repo="${esc(repo)}" data-path="${esc(path)}">Rebuild metadata</button>` : "")}
${panel("Use " + selected, `${snippets({ name: repo, public: data.public }, dependency)}${data.public ? `<div class="wrap badge-row"><img class="badge" src="${esc(badge)}" alt="Latest public version" height="20">${copy(`![Latest version](${badge})`, "Copy badge")}</div>` : ""}`, "c5 r2")}
${panel("Downloads · 30 days", sparkline(data.stats.daily), "c7")}</div>`;
}

function sparkline(daily: number[]) {
  const maximum = daily.reduce((top, value) => Math.max(top, value), 1);
  const points = daily.map((value, i) => (i * 10) + "," + (42 - value / maximum * 36)).join(" ");
  const total = daily.reduce((sum, value) => sum + value, 0);
  return `<p class="section-h num">${number(total)}</p>
<svg class="chart" viewBox="0 0 290 48" role="img" aria-label="${number(total)} downloads in the last 30 days"><polyline points="${points}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}

export async function repositoriesView(viewer: Viewer) {
  const { repos } = await api<{ repos: Repo[] }>("repositories");
  const items = repos.map((repo) => `<tr><td><a class="click-name linkid" href="${hash("browse", repo.name)}">${esc(repo.name)}</a><small class="sub">${esc(repo.kind)}, ${repo.public ? "public" : "private"}</small></td>
<td class="hm">${esc(repo.kind)}</td><td class="hm">${repo.public ? "Public" : "Private"}</td>
<td class="r">${viewer.admin ? `<button class="mini" data-action="edit-repo" data-repo="${esc(repo.name)}">Edit<span class="sr"> ${esc(repo.name)}</span></button>` : ""}</td></tr>`);
  return title("Repositories") + `<div class="bento">${panel("Repositories",
    items.length ? `<table class="tbl dev-tbl"><thead><tr><th scope="col">Name</th><th class="hm" scope="col">Type</th><th class="hm" scope="col">Visibility</th><th scope="col" class="r">Actions</th></tr></thead><tbody>${items.join("")}</tbody></table>` :
      empty("No repositories to show."), "c12", viewer.admin ? '<button class="mini" data-action="edit-repo">New repository</button>' : "")}</div>`;
}

export async function tokensView(viewer: Viewer) {
  if (!viewer.admin) return title("Tokens") + restricted(viewer);
  const { tokens } = await api<{ tokens: TokenRow[] }>("tokens");
  const access = (token: TokenRow) => token.revoked_at ? "Revoked" : token.admin ? "Admin" : `${number(token.grants.length)} ${token.grants.length === 1 ? "grant" : "grants"}`;
  const rows = tokens.map((token) => `<tr><td>${esc(token.name)}<small class="sub">${access(token)}</small></td><td class="hm">${access(token)}</td>
<td class="hm">${token.last_used_at ? esc(date(token.last_used_at)) : "Never"}</td>
<td class="r">${token.revoked_at ? "" : `<button class="mini" data-action="edit-token" data-token="${esc(token.name)}">Edit<span class="sr"> ${esc(token.name)}</span></button>
${token.name === viewer.name ? "" : `<button class="mini danger" data-action="revoke-token" data-token="${esc(token.name)}">Revoke<span class="sr"> ${esc(token.name)}</span></button>`}`}</td></tr>`).join("");
  return title("Tokens") + `<div class="bento">${panel("Access tokens", `<table class="tbl dev-tbl"><thead><tr><th scope="col">Name</th><th class="hm" scope="col">Access</th><th class="hm" scope="col">Last used</th><th scope="col" class="r">Actions</th></tr></thead><tbody>${rows}</tbody></table>`,
    "c12", '<button class="mini" data-action="edit-token">New token</button>')}</div>`;
}

export async function settingsView(viewer: Viewer) {
  if (!viewer.admin) return title("Settings") + restricted(viewer);
  const data = await api<{
    settings: Record<string, string>; discord: boolean;
    audit: { action: string; at: number; actor: string | null; target: string | null }[];
    version?: string; latest?: string | null;
  }>("settings");
  const settings = form("settings",
    field("Storage cap in bytes", "storage_limit", data.settings.storage_limit, 'type="number" min="1" required') +
    field("Snapshot builds to keep", "snapshot_builds", data.settings.snapshot_builds, 'type="number" min="1" max="100" required') +
    field("Snapshot age in days", "snapshot_days", data.settings.snapshot_days, 'type="number" min="1" max="3650" required'),
  "Save settings");
  const discord = `<div class="stack"><p class="lede">${data.discord ? "Webhook is configured." : "Set DISCORD_WEBHOOK_URL to enable notifications."}</p>
${data.discord ? button("Send test message", "discord") : ""}</div>`;
  const audit = data.audit.map((entry) => `<div class="l wide"><span class="t">${esc(date(entry.at))}</span>
<span class="k">${esc(entry.action)}</span><span class="s">${esc(entry.actor ?? "")} ${esc(entry.target ?? "")}</span></div>`).join("");
  return title("Settings") + `<div class="bento">${panel("Limits and retention", settings, "c5 r2")}${panel("Version", versionStatus(data.version, data.latest), "c7")}${panel("Discord", discord, "c7")}
${panel("Audit log", audit ? `<div class="log">${audit}</div>` : empty("No entries yet."))}</div>`;
}

// Compares release numbers only, so 0.10.0 beats 0.9.1.
function newer(latest: string, running: string) {
  const parts = (value: string) => value.replace(/^v/, "").split(/[-+]/)[0].split(".").map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [parts(latest), parts(running)];
  const at = [0, 1, 2].find((i) => (a[i] ?? 0) !== (b[i] ?? 0));
  return at !== undefined && (a[at] ?? 0) > (b[at] ?? 0);
}

function versionStatus(running?: string, latest?: string | null) {
  const outdated = running && latest && newer(latest, running);
  const note = !running || !latest ? "Couldn't check for a newer version." : outdated ? `Version ${latest} is out. You're running an older one.` : "Up to date.";
  return `<div class="stack"><p class="release num">${esc(running ?? "Unknown")}</p><p class="lede${outdated ? " red" : ""}">${esc(note)}</p>
${outdated ? '<div class="wrap"><a class="mini" href="https://github.com/arcadelabs/jarshelf/blob/main/docs/updating.md" rel="noreferrer">How to update</a></div>' : ""}</div>`;
}

function restricted(viewer: Viewer) {
  return viewer.name ? empty("An administrator token is required.") :
    '<p class="lede"><a href="#/login">Sign in</a> with an administrator token.</p>';
}

export async function loginView(demo: boolean) {
  const hint = demo ? await api<{ token: string }>("demo") : null;
  return `<div class="gate"><h1 class="setup-title">Sign<br>in</h1><p class="lede">Use a token with manage or administrator access.</p>
${hint ? `<div class="stack"><p class="lede">Publish to the sandbox with this token.</p><pre class="raw tok">${esc(hint.token)}</pre>${copy(hint.token, "Copy sandbox token")}</div>` : ""}
${form("login", field("Access token", "token", "", 'type="password" required autocomplete="current-password" placeholder="name:token"'), "Sign in")}
<div class="stripe" aria-hidden="true"></div></div>`;
}

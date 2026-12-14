import { newSession, session } from "../auth/session";
import { project } from "../config";
import { escapeMarkup } from "../text";
import { icon } from "../ui/icons";

const version = encodeURIComponent(project.version);
const title = project.name[0].toUpperCase() + project.name.slice(1);

const nav = [
  ["overview", "Overview", ""], ["browse", "Browse", "browse"], ["repositories", "Repos", "repositories"],
  ["tokens", "Tokens", "tokens"], ["settings", "Settings", "settings"],
] as const;

export const htmlHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

export function frame(content: string, csrf = "", app = false) {
  return `<!doctype html>
<html lang="en"${app ? ' class="js"' : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0B0B0B">
<meta name="csrf" content="${escapeMarkup(csrf)}">
<meta name="jarshelf-version" content="${version}">
<meta name="apple-mobile-web-app-capable" content="yes">
<title>${title}</title>
<link rel="stylesheet" href="/assets/app.css?v=${version}">
<link rel="icon" href="/assets/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/assets/icon-180.png">
<link rel="manifest" href="/manifest.webmanifest">
${app ? `<script type="module" src="/assets/app.js?v=${version}"></script>` : ""}
</head>
<body>${content}</body>
</html>`;
}

export async function shell(request: Request, env: Env) {
  const current = await session(request, env);
  const fresh = current ? null : await newSession(env, null);
  const data = current ?? fresh!.data;
  const links = (mobile: boolean) => nav.map(([id, label, hash]) =>
    `<a href="#/${hash}" data-nav="${id}">${mobile ? icon(id) : ""}${label}</a>`).join("");
  const banner = env.DEMO_MODE === "true"
    ? '<p class="demo-banner">Public demo. The sandbox wipes hourly.</p>' : "";
  const bootstrapped = await env.DB.prepare("SELECT 1 FROM settings WHERE name = 'setup_complete'").first();
  const firstRun = bootstrapped ? "" : '<a class="mini" href="/setup">Set up</a>';
  const content = `<a class="skip" href="#view" data-skip>Skip to content</a>
<header class="bar">
<a class="logo" href="#/">${title}</a>
<nav class="tabsnav" aria-label="Main">${links(false)}</nav>
<span class="sp"></span>
<span class="sync warn" id="health"><i aria-hidden="true"></i><b>Checking</b></span>
${firstRun}
<button class="ibtn" id="search" aria-label="Search" title="Search (/)">${icon("search")}</button>
<button class="av" id="account" aria-label="Account">${icon("account")}</button>
</header>
${banner}
<main id="view" tabindex="-1"></main>
<nav class="dock" aria-label="Main">${links(true)}</nav>
<div class="scrim" id="scrim" hidden></div>
<section class="sheet" id="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" hidden>
<div class="grab" aria-hidden="true"></div>
<header class="sh-head"><h2 id="sheet-title"></h2><button class="ibtn" id="sheet-close" aria-label="Close">${icon("close")}</button></header>
<div class="sh-body" id="sheet-body"></div>
</section>
<div class="toast" id="toast" role="status" hidden></div>`;
  const headers = new Headers(htmlHeaders);
  if (fresh) headers.set("Set-Cookie", fresh.cookie);
  return new Response(frame(content, data.csrf, true), { headers });
}

export function serviceWorker() {
  const assets = ["/assets/app.css", "/assets/app.js", "/assets/icon.svg", "/fonts/archivo.woff2", "/fonts/jetbrains-mono.woff2"]
    .map((asset) => asset + "?v=" + version);
  const offline = frame('<main class="gate"><h1 class="setup-title">Offline</h1><p class="lede">Reconnect to browse the repository.</p><a class="bb solid" href="/">Try again</a></main>');
  const script = `const name = ${JSON.stringify("jarshelf-shell-" + version)};
const assets = ${JSON.stringify(assets)};
self.addEventListener("install", (e) => e.waitUntil(caches.open(name).then((cache) => cache.addAll(assets)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith("jarshelf-shell-") && key !== name).map((key) => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (assets.includes(url.pathname + url.search)) {
    e.respondWith(caches.open(name).then((cache) => cache.match(e.request)).then((cached) => cached || fetch(e.request)));
  } else if (e.request.mode === "navigate" && url.pathname === "/") {
    e.respondWith(fetch(e.request).catch(() => new Response(${JSON.stringify(offline)}, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'self'; object-src 'none'" }
    })));
  }
});
`;
  return new Response(script, { headers: { "Content-Type": "text/javascript; charset=utf-8",
    "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" } });
}

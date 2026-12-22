import { escapeMarkup as esc } from "../text";
import { proxyPresets } from "../config";
import { api, ApiError, hash, query, version } from "./client";
import { button, copy, empty, field, form, number, title } from "./components";
import { grantRow, repositoryForm, repositoryInput, tokenForm, tokenInput } from "./forms";
import {
  artifactHref, artifactView, browseFiles, browseView, fileView, loginView, overviewView,
  repositoriesView, settingsView, tokensView,
} from "./views";
import type { Repo, TokenRow, Viewer } from "./views";
import { chooseTool } from "./snippets";

const view = document.querySelector<HTMLElement>("#view")!;
const sheet = document.querySelector<HTMLElement>("#sheet")!;
const sheetTitle = document.querySelector<HTMLElement>("#sheet-title")!;
const sheetBody = document.querySelector<HTMLElement>("#sheet-body")!;
const sheetClose = document.querySelector<HTMLButtonElement>("#sheet-close")!;
const scrim = document.querySelector<HTMLElement>("#scrim")!;
const live = document.querySelector<HTMLElement>("#toast")!;
const account = document.querySelector<HTMLButtonElement>("#account")!;
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const background = [...document.querySelectorAll<HTMLElement>(".bar, .dock, .skip"), view];
let viewer: Viewer = { name: null, admin: false };
let returnFocus: HTMLElement | null = null;
let hideSheet = 0;
let toastTimer = 0;
let toastHide = 0;
let renderID = 0;

function toast(text: string, bad = false) {
  clearTimeout(toastTimer);
  clearTimeout(toastHide);
  live.textContent = text;
  live.hidden = false;
  live.classList.toggle("bad", bad);
  requestAnimationFrame(() => live.classList.add("on"));
  toastTimer = window.setTimeout(() => {
    live.classList.remove("on");
    toastHide = window.setTimeout(() => { live.hidden = true; }, reduced.matches ? 0 : 300);
  }, 3200);
}

function openSheet(label: string, body: string) {
  if (!sheet.classList.contains("on")) returnFocus = document.activeElement as HTMLElement | null;
  clearTimeout(hideSheet);
  sheetTitle.textContent = label;
  sheetBody.innerHTML = body;
  sheet.hidden = false;
  scrim.hidden = false;
  background.forEach((element) => { element.inert = true; });
  document.body.classList.add("locked");
  requestAnimationFrame(() => {
    sheet.classList.add("on");
    scrim.classList.add("on");
    (sheetBody.querySelector<HTMLElement>("input:not([readonly]), textarea, select") ?? sheetClose).focus();
  });
}

function closeSheet(restore = true) {
  if (sheet.hidden) return;
  sheet.classList.remove("on");
  scrim.classList.remove("on");
  document.body.classList.remove("locked");
  background.forEach((element) => { element.inert = false; });
  if (restore) returnFocus?.focus();
  returnFocus = null;
  hideSheet = window.setTimeout(() => {
    sheet.hidden = true;
    scrim.hidden = true;
    sheetBody.replaceChildren();
  }, reduced.matches ? 0 : 450);
}

function reveal(quiet: boolean) {
  const cards = [...view.querySelectorAll<HTMLElement>(".rv")];
  if (quiet || reduced.matches || !("IntersectionObserver" in window)) {
    cards.forEach((card) => card.classList.add("in"));
    return;
  }
  const observer = new IntersectionObserver((items) => {
    for (const entry of items) {
      if (!entry.isIntersecting) continue;
      const card = entry.target as HTMLElement;
      card.classList.add("in");
      observer.unobserve(card);
    }
  }, { threshold: 0.08 });
  cards.forEach((card, index) => {
    card.style.transitionDelay = Math.min(6, index) * 70 + "ms";
    observer.observe(card);
  });
  window.setTimeout(() => {
    for (const card of cards) {
      const rect = card.getBoundingClientRect();
      if (rect.top < innerHeight && rect.bottom > 0) card.classList.add("in");
    }
  }, 1600);

  for (const node of view.querySelectorAll<HTMLElement>("[data-count]")) {
    const end = Number(node.dataset.count);
    const started = performance.now();
    const tick = (now: number) => {
      const ratio = Math.min(1, (now - started) / 1100);
      node.textContent = number(Math.round(end * (1 - (1 - ratio) ** 4)));
      if (ratio < 1 && node.isConnected) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

function currentRoute() {
  const route = location.hash.replace(/^#\/?/, "");
  const at = route.indexOf("?");
  const path = at < 0 ? route : route.slice(0, at);
  const params = new URLSearchParams(at < 0 ? "" : route.slice(at + 1));
  const [page, repo, ...rest] = path.split("/").map(decodeURIComponent);
  return { page, repo, path: rest.join("/"), params };
}

async function render(quiet = false, moveFocus = false) {
  const id = ++renderID;
  if (!quiet) view.innerHTML = '<div class="loading" aria-label="Loading"><div class="skel"></div><div class="skel"></div></div>';
  try {
    const route = currentRoute();
    const main = { artifact: "browse", search: "browse" }[route.page] ?? (route.page || "overview");
    for (const link of document.querySelectorAll<HTMLElement>("[data-nav]")) {
      if (link.dataset.nav === main) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    let html: string;
    switch (route.page) {
      case "": case "search": html = await overviewView(); break;
      case "browse": html = await browseView(route.repo, route.path); break;
      case "artifact": html = await artifactView(route.repo, route.path, route.params.get("v")); break;
      case "repositories": html = await repositoriesView(viewer); break;
      case "tokens": html = await tokensView(viewer); break;
      case "settings": html = await settingsView(viewer); break;
      case "login": html = await loginView(Boolean(document.querySelector(".demo-banner"))); break;
      default: html = title("Page not found") + '<a class="mini" href="#/">Overview</a>';
    }
    if (id !== renderID) return;
    view.classList.toggle("quiet", quiet);
    view.innerHTML = html;
    reveal(quiet);
    if (quiet) requestAnimationFrame(() => requestAnimationFrame(() => view.classList.remove("quiet")));
    if (moveFocus) {
      window.scrollTo(0, 0);
      view.focus({ preventScroll: true });
    }
    if (route.page === "search") showSearch();
  } catch (error) {
    if (id !== renderID) return;
    const message = error instanceof Error ? error.message : "Try again";
    const link = error instanceof ApiError && error.status === 401 ? '<a class="mini" href="#/login">Sign in</a>' : "";
    view.innerHTML = `<div class="oops">${title("Page unavailable")}<p class="lede">${esc(message)}</p>
<div class="wrap">${link}${button("Try again", "retry")}</div></div>`;
  }
}

function showSearch() {
  openSheet("Search artifacts", `<div class="search-field">${field("Group ID, artifact ID or version", "search", "", 'type="search" autocomplete="off"')}</div>
<div data-search-results aria-live="polite">${empty("Enter an artifact or version.")}</div>`);
}

let searchTimer = 0;
function searchInput(input: HTMLInputElement) {
  clearTimeout(searchTimer);
  const value = input.value;
  const results = sheetBody.querySelector<HTMLElement>("[data-search-results]")!;
  searchTimer = window.setTimeout(async () => {
    try {
      const data = await api<{ results: { repo: string; artifact_path: string; version: string }[] }>(
        "search?" + query({ q: value }),
      );
      if (!results.isConnected || input.value !== value) return;
      results.innerHTML = data.results.length ? `<ul class="hits">${data.results.map((row) =>
        `<li><a href="${artifactHref(row.repo, row.artifact_path)}?v=${encodeURIComponent(row.version)}">${esc(row.artifact_path.replaceAll("/", "."))}
<span class="path">${esc(row.repo)} · ${esc(row.version)}</span></a></li>`).join("")}</ul>` : empty("No matching artifacts.");
    } catch {
      if (results.isConnected) results.textContent = "Search couldn't load.";
    }
  }, 180);
}

function confirmAction(label: string, message: string, action: string, fields: Record<string, string>) {
  const hidden = Object.entries(fields).map(([name, value]) =>
    `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`).join("");
  openSheet(label, form(action, `<p class="lede">${esc(message)}</p>${hidden}`, label));
}

async function act(el: HTMLElement) {
  const { action, repo, path, token, version: release } = el.dataset;
  switch (action) {
    case "retry": return render();
    case "tool": return chooseTool(view, el.dataset.tool!);
    case "edit-repo": {
      const { repos } = await api<{ repos: Repo[] }>("repositories");
      return openSheet(repo ? "Edit repository" : "New repository", repositoryForm(repos, repos.find(({ name }) => name === repo)));
    }
    case "edit-token": {
      const { repos } = await api<{ repos: Repo[] }>("repositories");
      const { tokens } = token ? await api<{ tokens: TokenRow[] }>("tokens") : { tokens: [] };
      return openSheet(token ? "Edit token" : "New token", tokenForm(repos, tokens.find(({ name }) => name === token)));
    }
    case "revoke-token": return confirmAction("Revoke token", `Revoke ${token}? Existing sessions lose access.`, "tokens/revoke", { name: token! });
    case "delete-version": return confirmAction("Delete version", `Delete every file in version ${release}?`, "version/delete", { repo: repo!, artifact: path!, version: release! });
    case "add-grant": {
      const list = sheetBody.querySelector<HTMLElement>("[data-grants]")!;
      list.insertAdjacentHTML("beforeend", grantRow());
      list.querySelectorAll<HTMLInputElement>('input[name="grant-repo"]').item(list.children.length - 1)?.focus();
      return;
    }
    case "remove-grant": {
      el.closest(".grant-row")?.remove();
      sheetBody.querySelector<HTMLButtonElement>('[data-action="add-grant"]')?.focus();
      return;
    }
    case "rebuild": return confirmAction("Rebuild metadata", "Regenerate Maven metadata from indexed versions.", "version/rebuild", { repo: repo!, artifact: path! });
    case "file": return openSheet(path!.split("/").at(-1)!, await fileView(repo!, path!));
    case "browse-more": {
      const html = await browseFiles(repo!, path!, el.dataset.cursor ?? "");
      const table = view.querySelector<HTMLElement>("[data-file-table]");
      if (el.isConnected && table) {
        table.innerHTML = html;
        table.querySelector<HTMLElement>(".click-name")?.focus();
      }
      return;
    }
    case "discord":
      return confirmAction("Send test message", "Send one message to the configured Discord channel?", "settings/discord", {});
  }
}

async function submit(element: HTMLFormElement) {
  const action = element.dataset.form!;
  const values = new FormData(element);
  const error = element.querySelector<HTMLElement>(".err")!;
  const submitter = element.querySelector<HTMLButtonElement>('button:not([type="button"])')!;
  submitter.disabled = true;
  error.textContent = "";
  try {
    let data: object = Object.fromEntries(values);
    if (action.startsWith("repositories/")) data = repositoryInput(values);
    if (action === "tokens/create" || action === "tokens/update") data = tokenInput(values);
    if (action === "settings") data = Object.fromEntries([...values].map(([key, value]) => [key, Number(value)]));

    const result = await api<{ token?: string }>(action, data);
    if (action === "login" || action === "logout") {
      history.replaceState(null, "", action === "login" ? "/" : "/#/login");
      return location.reload();
    }
    if (result?.token) {
      openSheet("Token created", `<div class="stack"><p class="lede">Copy this token now. You'll only see it once.</p>
<pre class="raw tok">${esc(result.token)}</pre><div class="wrap">${copy(result.token, "Copy token")}</div></div>`);
    } else {
      closeSheet();
      toast(action === "settings/discord" ? "Message sent" : "Saved");
    }
    if (action === "version/delete") {
      location.hash = hash("browse", String(values.get("repo")), String(values.get("artifact")));
      return;
    }
    await render(true);
  } catch (failure) {
    error.textContent = failure instanceof Error ? failure.message : "Couldn't save";
  } finally {
    submitter.disabled = false;
  }
}

async function health() {
  const state = document.querySelector<HTMLElement>("#health")!;
  try {
    const data = await api<{ d1: string; r2: string }>("health");
    if (data.d1 !== "ok" || data.r2 !== "ok") throw new Error("Unhealthy");
    state.classList.remove("warn");
    state.querySelector("b")!.textContent = "Healthy";
  } catch {
    state.classList.add("warn");
    state.querySelector("b")!.textContent = "Unavailable";
  }
}

document.addEventListener("click", async (event) => {
  const el = (event.target as HTMLElement).closest<HTMLElement>("[data-action], [data-copy], [data-skip]");
  if (!el) {
    if ((event.target as HTMLElement).closest("a[href^='#/']") && sheet.classList.contains("on")) closeSheet(false);
    return;
  }
  try {
    if (el.hasAttribute("data-skip")) {
      event.preventDefault();
      view.focus();
    } else if (el.dataset.copy !== undefined) {
      await navigator.clipboard.writeText(el.dataset.copy);
      toast("Copied");
    } else {
      await act(el);
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : "Couldn't finish", true);
  }
});

function readout(event: Event) {
  const jar = (event.target as HTMLElement).closest<HTMLElement>("[data-jar]");
  const [name, detail] = jar ? view.querySelectorAll("[data-readout] > *") : [];
  if (!name) return;
  name.textContent = jar!.dataset.jar!;
  detail.textContent = jar!.dataset.detail!;
}
view.addEventListener("pointerover", readout);
view.addEventListener("focusin", readout);

document.addEventListener("submit", (event) => {
  if (!(event.target instanceof HTMLFormElement) || !event.target.dataset.form) return;
  event.preventDefault();
  void submit(event.target);
});

sheetBody.addEventListener("input", (event) => {
  if (event.target instanceof HTMLInputElement && event.target.name === "search") searchInput(event.target);
});

sheetBody.addEventListener("change", (event) => {
  if (!(event.target instanceof HTMLSelectElement) || !event.target.form) return;
  if (event.target.name === "kind") {
    const kind = event.target.value;
    for (const section of sheetBody.querySelectorAll<HTMLElement>("[data-kind]")) {
      section.hidden = section.dataset.kind !== kind;
      section.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea")
        .forEach((input) => { input.disabled = Boolean(section.hidden); });
    }
  }
  if (event.target.name === "preset" && Object.hasOwn(proxyPresets, event.target.value)) {
    const upstream = event.target.form.elements.namedItem("upstream") as HTMLInputElement;
    upstream.value = proxyPresets[event.target.value as keyof typeof proxyPresets];
  }
});

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  const editing = target.matches("input, textarea, select, [contenteditable='true']");
  if ((!editing && event.key === "/") || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")) {
    event.preventDefault();
    showSearch();
  }
  if (sheet.hidden || !sheet.classList.contains("on")) return;
  if (event.key === "Escape") closeSheet();
  if (event.key !== "Tab") return;
  const items = [...sheet.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex='0']")]
    .filter((node) => !node.matches(":disabled, [type='hidden']") && node.getClientRects().length > 0);
  if (event.shiftKey && document.activeElement === items[0]) {
    event.preventDefault();
    items.at(-1)?.focus();
  } else if (!event.shiftKey && document.activeElement === items.at(-1)) {
    event.preventDefault();
    items[0]?.focus();
  }
});

window.addEventListener("hashchange", () => { closeSheet(false); void render(false, true); });
document.querySelector("#search")!.addEventListener("click", showSearch);
sheetClose.addEventListener("click", () => closeSheet());
scrim.addEventListener("click", () => closeSheet());
account.addEventListener("click", () => {
  if (!viewer.name) { location.hash = "#/login"; return; }
  openSheet("Account", form("logout", `<p class="lede">Signed in as ${esc(viewer.name)}.</p>`, "Sign out"));
});

void health();
window.setInterval(() => { if (document.visibilityState === "visible") void health(); }, 60_000);
try {
  viewer = await api<Viewer>("session");
  if (viewer.name) {
    const initials = viewer.name.slice(0, 2).toUpperCase();
    account.textContent = initials;
    account.setAttribute("aria-label", `${initials}, account for ${viewer.name}`);
  }
} catch {
  // The dashboard can still show public repositories.
}
void render();
if ("serviceWorker" in navigator && version) void navigator.serviceWorker.register("/sw.js?v=" + version);

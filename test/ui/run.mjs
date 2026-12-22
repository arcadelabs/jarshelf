import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { localWorker } from "../../scripts/local-worker.mjs";
import { failure, nodeAndWrangler, receipt, toolVersion } from "../verification.mjs";

const root = new URL("../../", import.meta.url);
process.chdir(fileURLToPath(root));
const durable = resolve(".wrangler/ui-verify");
const profile = resolve(durable, "edge-" + Date.now());
await mkdir(profile, { recursive: true });
const launcher = process.env.BROWSER_BIN ?? (process.platform === "darwin"
  ? "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" : "chromium");
const lighthouse = process.env.LIGHTHOUSE_CLI;
const versions = {
  ...nodeAndWrangler,
  Browser: toolVersion(launcher, ["--version"])[0],
  Lighthouse: lighthouse && toolVersion(process.execPath, [lighthouse, "--version"])[0],
};
const pages = [
  ["/#/", "Overview"], ["/#/browse", "Browse"], ["/#/browse/releases/dev/jarshelf/widget/1.0", "1.0"],
  ["/#/artifact/releases/dev/jarshelf/widget", "widget"], ["/#/repositories", "Repositories"],
  ["/#/tokens", "Tokens"], ["/#/settings", "Settings"], ["/#/login", "Sign"],
];
const checks = {
  "Local Worker": "fail",
  "Browser session and setup": "blocked",
  "Mobile layout": "blocked",
  "Desktop layout": "blocked",
  "Keyboard, search and same-origin requests": "blocked",
  ...Object.fromEntries(pages.map(([, page]) => ["Lighthouse " + page, lighthouse ? "blocked" : "skip, set LIGHTHOUSE_CLI"])),
};
let current = "Local Worker";
let worker;
let browser;
let browserExit;
let socket;
try {
  worker = await localWorker();
  checks[current] = "pass";
  current = "Browser session and setup";
  browser = spawn(launcher, [
    "--headless=new", "--no-first-run", "--disable-sync", "--disable-background-networking",
    "--disable-component-update", "--remote-debugging-port=0", "--no-default-browser-check",
    "--user-data-dir=" + profile, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, TMPDIR: durable, TMP: durable, TEMP: durable } });
  browserExit = once(browser, "exit").catch(() => undefined);
  const port = await new Promise((ready, fail) => {
    let output = "";
    const startupError = (message) => new Error(message + (output ? "\n" + output.trim() : ""));
    const timer = setTimeout(() => fail(startupError("The browser didn't start")), 10_000);
    browser.stderr.on("data", (data) => {
      output = (output + data).slice(-1200);
      const match = /DevTools listening on ws:\/\/127.0.0.1:(\d+)/.exec(output);
      if (!match) return;
      clearTimeout(timer);
      ready(Number(match[1]));
    });
    browser.once("error", (error) => { clearTimeout(timer); fail(error); });
    browserExit.then(([code, signal] = []) => {
      clearTimeout(timer);
      fail(startupError("The browser exited (" + (signal ?? code ?? "unknown") + ")"));
    });
  });
  const [target] = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((item) => item.type === "page");
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");
  const pending = new Map();
  let serial = 0;
  const origins = new Set();
  const exceptions = [];
  socket.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
    if (msg.method === "Network.requestWillBeSent" && msg.params.request.url.startsWith("http")) {
      origins.add(new URL(msg.params.request.url).origin);
    }
    if (msg.method === "Runtime.exceptionThrown") exceptions.push(msg.params.exceptionDetails.text);
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => reject(new Error(method + " times out")), 15_000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const js = async (expression) => {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const read = async (expression) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      try { return await js(expression); } catch (error) {
        if (!/navigated|context/i.test(error.message) || attempt === 4) throw error;
      }
    }
  };
  const waitFor = (selector, text) => read(`new Promise((resolve, reject) => {
    const match = () => [...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.textContent.includes(${JSON.stringify(text)}));
    if (match()) return resolve(true);
    const observer = new MutationObserver(() => { if (match()) { observer.disconnect(); clearTimeout(timer); resolve(true); } });
    const timer = setTimeout(() => { observer.disconnect(); reject(new Error(document.body.innerText.slice(0, 500))); }, 8000);
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  })`);
  const navigate = async (path) => {
    await cdp("Page.navigate", { url: worker.url + path });
    await read(`new Promise((resolve) => document.readyState !== "loading" ? resolve() : addEventListener("DOMContentLoaded", resolve, { once: true }))`);
  };
  const key = (key, code, shift = false) => cdp("Input.dispatchKeyEvent", {
    type: "keyDown", key, code, modifiers: shift ? 8 : 0,
    windowsVirtualKeyCode: ({ Tab: 9, Escape: 27, "/": 191 })[key],
  });
  for (const method of ["Page.enable", "Runtime.enable", "Network.enable"]) await cdp(method);
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  await navigate("/setup");
  await waitFor("h1", "Set up");
  assert.equal(await js("document.documentElement.scrollWidth"), 375);
  const result = await fetch(worker.url + "/setup", {
    method: "POST", body: new URLSearchParams({ secret: "local-tests-fake-setup-secret" }),
  });
  const token = (await result.text()).match(/<pre>(admin:[\w-]{43})<\/pre>/)[1];
  assert.equal((await fetch(worker.url + "/releases/dev/jarshelf/widget/1.0/widget-1.0.jar", {
    method: "PUT", headers: { Authorization: "Bearer " + token }, body: "browser fixture",
  })).status, 201);
  await navigate("/#/login");
  await waitFor("h1", "Sign");
  await js(`(() => { const field = document.querySelector('[name=token]'); field.value = ${JSON.stringify(token)}; setTimeout(() => field.form.requestSubmit(), 0); })()`);
  await waitFor("h1", "Overview");
  await waitFor("#account", "AD");

  checks[current] = "pass";
  for (const viewport of [[375, 812], [1440, 1000]]) {
    current = viewport[0] === 375 ? "Mobile layout" : "Desktop layout";
    await cdp("Emulation.setDeviceMetricsOverride", { width: viewport[0], height: viewport[1], deviceScaleFactor: 1, mobile: viewport[0] === 375 });
    for (const [path, heading] of pages) {
      await navigate(path);
      await waitFor("h1", heading);
      const width = await js("document.documentElement.scrollWidth");
      assert.ok(width <= viewport[0], path + ": " + width);
      assert.equal(await js(`!!document.querySelector("${viewport[0] === 375 ? ".dock" : ".tabsnav"}").getClientRects().length`), true);
    }
    await navigate("/#/");
    await waitFor("h1", "Overview");
    const png = await cdp("Page.captureScreenshot", { format: "png" });
    await writeFile(resolve(durable, `overview-${viewport[0]}.png`), Buffer.from(png.data, "base64"));
    checks[current] = "pass";
    console.log(`${viewport[0]} px: ${pages.length} pages rendered without page overflow`);
  }
  current = "Snippets on every browse level";
  const shown = () => js(`[...document.querySelectorAll("[data-tool-body]:not([hidden]) pre")].map((item) => item.textContent)`);
  await navigate("/#/browse");
  await waitFor("h1", "Browse");
  assert.deepEqual(await shown(), [`<repository>\n  <id>jarshelf-public</id>\n  <url>${worker.url}/public</url>\n</repository>`]);
  await navigate("/#/browse/releases/dev");
  await waitFor("h1", "dev");
  assert.equal((await shown()).length, 1);
  await js(`document.querySelector('[data-tool=kotlin]').click()`);
  const repository = `maven("${worker.url}/releases")`;
  const dependency = `implementation("dev.jarshelf:widget:1.0")`;
  assert.deepEqual(await shown(), [repository]);
  for (const [path, heading] of [["browse/releases/dev/jarshelf/widget", "widget"], ["browse/releases/dev/jarshelf/widget/1.0", "1.0"], ["artifact/releases/dev/jarshelf/widget", "widget"]]) {
    await navigate("/#/" + path);
    await waitFor("h1", heading);
    await waitFor("#view", dependency);
    assert.deepEqual(await shown(), [repository, dependency], path);
  }
  checks[current] = "pass";
  current = "Keyboard, search and same-origin requests";
  await navigate("/?keyboard=1");
  await waitFor("h1", "Overview");
  await key("Tab", "Tab");
  assert.equal(await js("document.activeElement.className"), "skip");
  await key("/", "Slash");
  await waitFor("#sheet-title", "Search artifacts");
  assert.equal(await js("new Promise((resolve) => requestAnimationFrame(() => resolve(document.activeElement.name)))"), "search");
  await js(`(() => { const input = document.activeElement; input.value = 'widget'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await waitFor(".hits", "widget");
  await key("Escape", "Escape");
  assert.equal(await js("document.querySelector('#sheet').classList.contains('on')"), false);
  assert.deepEqual([...origins], [worker.url]);
  assert.deepEqual(exceptions, []);
  console.log("Keyboard focus, search, Escape, session, and same-origin requests passed");

  checks[current] = "pass";
  if (lighthouse) {
    for (const [index, [path, name]] of pages.entries()) {
      current = "Lighthouse " + name;
      const report = resolve(durable, `lighthouse-${index}.json`);
      const command = spawn(process.execPath, [
        lighthouse, worker.url + path, `--port=${port}`, "--only-categories=accessibility", "--disable-storage-reset",
        "--output=json", `--output-path=${report}`, "--quiet",
      ], { env: { ...process.env, TMPDIR: durable }, stdio: ["ignore", "ignore", "inherit"] });
      const [code] = await once(command, "exit");
      assert.equal(code, 0, name);
      const value = JSON.parse(await readFile(report, "utf8"));
      const score = value.categories.accessibility.score * 100;
      const failed = value.categories.accessibility.auditRefs.map(({ id }) => value.audits[id]).filter((audit) => audit.score === 0);
      console.log(`Lighthouse ${name}: ${score} ${failed.map(({ id }) => id).join(", ")}`);
      assert.ok(score >= 95, name);
      checks[current] = "pass, " + score + " accessibility";
    }
  }
} catch (error) {
  checks[current] = failure(error);
  console.error(current + ": " + error.message.slice(-1500));
  process.exitCode = 1;
} finally {
  socket?.close();
  browser?.kill();
  await browserExit;
  await worker?.close();
  await receipt("UI", versions, checks);
}

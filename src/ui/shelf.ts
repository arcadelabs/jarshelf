import { escapeMarkup as esc } from "../text";
import { hash } from "./client";
import { date, number, size } from "./components";

export type Upload = { repo: string; artifact_path: string; version: string; uploader: string | null; uploaded_at: number; size: number };
export type Deploy = { repo: string; path: string; name: string; version: string; uploader: string | null; at: number; files: number; bytes: number };

const slots = 24, blocks = 40;

export function deploys(uploads: Upload[]) {
  const found = new Map<string, Deploy>();
  for (const file of uploads) {
    const key = [file.repo, file.artifact_path, file.version].join("\n");
    const deploy = found.get(key);
    if (deploy) {
      deploy.files++;
      deploy.bytes += file.size;
    } else {
      found.set(key, { repo: file.repo, path: file.artifact_path, name: file.artifact_path.split("/").at(-1)!, version: file.version,
        uploader: file.uploader, at: file.uploaded_at, files: 1, bytes: file.size });
    }
  }
  return [...found.values()];
}

export const contents = (deploy: Deploy) => `${number(deploy.files)} ${deploy.files === 1 ? "file" : "files"}, ${size(deploy.bytes)}`;

function jar(deploy?: Deploy) {
  const glass = '<path class="glass" d="M4.5 18.5l7-5h21l7 5v39h-35z"/>';
  if (!deploy) return `<svg viewBox="0 0 44 60" aria-hidden="true"><path class="lid" d="M8.5 3.5h27v7h-27z"/>${glass}</svg>`;
  // Log scale: 1 KB is nearly empty, 100 MB is full.
  const level = Math.round(36 * Math.min(1, Math.max(.08, (Math.log10(deploy.bytes + 1) - 3) / 5)));
  const rows = deploy.version.endsWith("-SNAPSHOT") ? Array.from({ length: Math.ceil(level / 4) }, (_, i) => `M7 ${53 - i * 4}h30v2h-30z`).join("") :
    `M7 ${55 - level}h30v${level}h-30z`;
  const tag = deploy.name.replace(/[^a-z0-9]/gi, "").slice(0, 3);
  return `<svg viewBox="0 0 44 60" aria-hidden="true">${glass}<path class="fill" d="${rows}"/>
<path class="tag" d="M7 29h30v14h-30z"/><text x="22" y="39.6" text-anchor="middle">${esc(tag)}</text><path class="lid" d="M8 3h28v8h-28z"/></svg>`;
}

export function rack(items: Deploy[]) {
  const detail = (item: Deploy) => [item.repo, item.path.split("/").slice(0, -1).join("."), contents(item), date(item.at)].filter(Boolean).join(" · ");
  const cells = Array.from({ length: slots }, (_, i) => {
    const item = items[i];
    const slot = `<span class="slot num" aria-hidden="true">${String(i + 1).padStart(2, "0")}</span>`;
    return item ? `<li><a class="jar" href="${hash("artifact", item.repo, item.path)}?v=${encodeURIComponent(item.version)}" data-jar="${esc(item.name + " " + item.version)}" data-detail="${esc(detail(item))}"
aria-label="${esc(`${item.name} ${item.version}, ${item.repo}, ${contents(item)}`)}">${jar(item)}</a>${slot}</li>` :
      `<li class="bare" aria-hidden="true"><span class="jar">${jar()}</span>${slot}</li>`;
  }).join("");
  return `<section class="shell"><div class="core"><h2 class="lab"><span>[ On the shelf ]</span><span>${items.length ? "Newest first" : "Empty"}</span></h2>
<ol class="rack">${cells}</ol><p class="readout" data-readout><b>${items.length ? esc(items[0].name + " " + items[0].version) : "Nothing here yet"}</b>
<span>${items.length ? esc(detail(items[0])) : "Each version you publish fills a jar."}</span></p>
${items.length ? '<p class="hint">Fuller jars hold bigger files. Striped jars are snapshots.</p>' : ""}</div></section>`;
}

export function crates(used: number, cap: number, label: string) {
  const full = cap > 0 ? Math.min(blocks, used / cap * blocks) : 0;
  const box = (i: number, width = 9) => `M${i % 20 * 10} ${i < 20 ? 11 : 0}h${width}v9h-${width}z`;
  const all = Array.from({ length: blocks }, (_, i) => i);
  const part = full % 1 ? box(Math.floor(full), Math.max(1, +(full % 1 * 9).toFixed(1))) : "";
  return `<svg class="crates${full >= blocks * .9 ? " hot" : ""}" viewBox="0 0 199 20" preserveAspectRatio="none" role="img" aria-label="${esc(`${label}: ${size(used)} of ${size(cap)}`)}">
<path d="${all.map((i) => box(i)).join("")}"/><path class="fill" d="${all.slice(0, Math.floor(full)).map((i) => box(i)).join("") + part}"/></svg>
<div class="k">of ${esc(size(cap))}. Each block is ${esc(size(cap / blocks))}.</div>`;
}

// Code 128, set B: bar and space widths by symbol value.
const symbols = ("212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 " +
  "223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 " +
  "132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 " +
  "312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 " +
  "241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 " +
  "411311 113141 114131 311141 411131 211412 211214 211232 2331112").split(" ");

export function barcode(text: string) {
  const values = [104, ...[...text].map((char) => char.charCodeAt(0) - 32)];
  if (values.some((value) => value < 0 || value > 104)) return "";
  const check = values.reduce((sum, value, i) => sum + value * Math.max(1, i), 0) % 103;
  let x = 0;
  const bars = [...values, check, 106].flatMap((value) => [...symbols[value]]).map((digit, i) => {
    const bar = i % 2 ? "" : `M${x} 0h${digit}v1h-${digit}z`;
    x += Number(digit);
    return bar;
  });
  return `<svg class="barcode" viewBox="0 0 ${x} 1" width="${x}" height="26" preserveAspectRatio="none" aria-hidden="true"><path d="${bars.join("")}"/></svg>`;
}

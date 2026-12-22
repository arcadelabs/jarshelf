import { escapeMarkup as esc } from "../text";
import { icon } from "./icons";

export const number = (value: number) => Intl.NumberFormat().format(value);
export const date = (value: number) => new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export function size(bytes: number) {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1000) return `${(bytes / 1000).toFixed(1)} KB`;
  return number(bytes) + " B";
}

// Steps the type down so the longest unbreakable part of a name fits its box.
export function fit(name: string) {
  const longest = Math.max(...name.split(/[-._ ]/).map((part) => part.length));
  return longest > 16 ? " fit-s" : longest > 11 ? " fit-m" : "";
}

export const breakable = (name: string) => esc(name).replace(/[._](?!\d)/g, "$&<wbr>");

export function title(name: string) {
  return `<h1 class="ptitle${fit(name)}">${breakable(name)}</h1>`;
}

export function empty(message: string) {
  return `<p class="empty">${esc(message)}</p>`;
}

export function panel(label: string, html: string, span = "c12", actions = "") {
  return `<section class="shell ${span} rv"><div class="core">
<h2 class="lab"><span>[ ${esc(label)} ]</span>${actions}</h2>${html}</div></section>`;
}

export function button(label: string, action = "", solid = false, glyph: "plus" | "arrow" = "arrow") {
  return `<button class="bb ${solid ? "solid" : "line"}"${action ? ` type="button" data-action="${esc(action)}"` : ""}>${esc(label)}<span class="o">${icon(glyph)}</span></button>`;
}

export function copy(value: string, label = "Copy") {
  return `<button type="button" class="mini" data-copy="${esc(value)}">${esc(label)}</button>`;
}

export function field(label: string, name: string, input = "", options = "") {
  return `<label class="fld"><span>${esc(label)}</span><input class="inp" name="${esc(name)}" value="${esc(input)}" ${options}></label>`;
}

export function select(label: string, name: string, choices: string[], current: string) {
  return `<label class="fld"><span>${esc(label)}</span><select class="inp" name="${esc(name)}">${choices.map((value) =>
    `<option value="${esc(value)}"${value === current ? " selected" : ""}>${esc(value)}</option>`).join("")}</select></label>`;
}

export function textarea(label: string, name: string, value: string) {
  return `<label class="fld"><span>${esc(label)}</span><textarea class="inp" name="${esc(name)}">${esc(value)}</textarea></label>`;
}

export function form(action: string, content: string, label: string) {
  return `<form class="form" data-form="${esc(action)}">${content}<p class="err" role="alert"></p>
<div class="wrap form-actions">${button(label, "", true)}</div></form>`;
}

// Maven 3.9 ComparableVersion parsing and ordering.
// Based on Apache Maven's ComparableVersion (Apache-2.0).
type Part = bigint | string | Part[];

const qualifiers = ["alpha", "beta", "milestone", "rc", "snapshot", "", "sp"];
const aliases: Record<string, string> = { ga: "", final: "", release: "", cr: "rc" };
const short: Record<string, string> = { a: "alpha", b: "beta", m: "milestone" };

function parse(text: string) {
  const version = text.toLowerCase();
  const root: Part[] = [];
  const lists = [root];
  let list = root;
  let start = 0;
  let numeric = false;

  function nest() {
    const inner: Part[] = [];
    list.push(inner);
    list = inner;
    lists.push(inner);
  }

  function add(end: number, followedByDigit = false) {
    if (start === end) {
      list.push(0n);
      return;
    }
    const part = version.slice(start, end);
    if (numeric) list.push(BigInt(part));
    else if (followedByDigit && Object.hasOwn(short, part)) list.push(short[part]);
    else list.push(Object.hasOwn(aliases, part) ? aliases[part] : part);
  }

  for (let i = 0; i < version.length; i++) {
    const char = version[i];
    if (char === "." || char === "-") {
      add(i);
      start = i + 1;
      if (char === "-") nest();
      continue;
    }

    const digit = char >= "0" && char <= "9";
    if (digit !== numeric && i > start) {
      if (digit && list.length) nest();
      add(i, digit);
      start = i;
      nest();
    }
    numeric = digit;
  }

  if (start < version.length) {
    if (!numeric && list.length) nest();
    add(version.length);
  }

  for (const parts of lists.reverse()) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i];
      if (part === 0n || part === "" || (Array.isArray(part) && part.length === 0)) {
        parts.splice(i, 1);
      } else if (!Array.isArray(part)) {
        break;
      }
    }
  }
  return root;
}

function order(part: Part): number {
  if (typeof part === "string") return 0;
  if (Array.isArray(part)) return 1;
  return 2;
}

function qualifier(part: string) {
  const rank = qualifiers.indexOf(part);
  return rank < 0 ? "7-" + part : String(rank);
}

function compare(left?: Part, right?: Part): number {
  if (left === undefined) return right === undefined ? 0 : -compare(right);
  if (right === undefined) {
    if (typeof left === "bigint") return left === 0n ? 0 : 1;
    if (typeof left === "string") return compare(left, "");
    for (const part of left) {
      const result = compare(part);
      if (result) return result;
    }
    return 0;
  }
  const orderDiff = order(left) - order(right);
  if (orderDiff) return orderDiff;
  if (Array.isArray(left) && Array.isArray(right)) {
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const result = compare(left[i], right[i]);
      if (result) return result;
    }
    return 0;
  }
  const a = typeof left === "string" ? qualifier(left) : left;
  const b = typeof right === "string" ? qualifier(right) : right;
  return a === b ? 0 : a < b ? -1 : 1;
}

export function compareVersions(left: string, right: string) {
  return compare(parse(left), parse(right));
}

export function sortVersions<T extends { version: string }>(rows: T[]) {
  return rows.map((row) => ({ row, parsed: parse(row.version) }))
    .sort((a, b) => compare(a.parsed, b.parsed))
    .map(({ row }) => row);
}

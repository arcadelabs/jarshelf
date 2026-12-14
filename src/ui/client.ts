export const version = document.querySelector<HTMLMetaElement>('meta[name="jarshelf-version"]')?.content ?? "";
const csrf = document.querySelector<HTMLMetaElement>('meta[name="csrf"]')?.content ?? "";

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function api<T>(path: string, input?: object): Promise<T> {
  const response = await fetch("/api/" + path, input === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-csrf": csrf },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new ApiError(response.status, await response.text());
  if (response.status === 204 || response.status === 201 && !response.headers.get("Content-Type")) {
    return undefined as T;
  }
  return response.json() as Promise<T>;
}

export function query(values: Record<string, string>) {
  return new URLSearchParams(values).toString();
}

export function assetPath(value: string) {
  return value.split("/").map(encodeURIComponent).join("/");
}

export function hash(page: string, repo?: string, path?: string) {
  return "#/" + page + (repo ? "/" + assetPath(repo) : "") + (path ? "/" + assetPath(path) : "");
}

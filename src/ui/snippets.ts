import { escapeMarkup as esc } from "../text";
import { project } from "../config";
import { assetPath } from "./client";
import { copy } from "./components";

export type Dependency = { group: string; artifact: string; version: string };
type Source = { name: string; url: string; public: boolean };
type Tool = {
  id: string; label: string; name: string; repositoryHint: string; dependencyHint: string;
  repository: (source: Source) => string; dependency: (item: Dependency) => string;
};

const storageKey = "jarshelf-tool";
const gradleHint = (file: string) => `Goes inside repositories { } in ${file}.`;
const gradleLogin = `    credentials {
        username = providers.environmentVariable("JARSHELF_USER").orNull
        password = providers.environmentVariable("JARSHELF_SECRET").orNull
    }`;

const tools: Tool[] = [
  {
    id: "maven", label: "Maven", name: "Maven",
    repositoryHint: "Goes inside <repositories> in pom.xml.",
    dependencyHint: "Goes inside <dependencies> in pom.xml.",
    repository: ({ name, url }) => `<repository>\n  <id>jarshelf-${name}</id>\n  <url>${url}</url>\n</repository>`,
    dependency: ({ group, artifact, version }) =>
      `<dependency>\n  <groupId>${group}</groupId>\n  <artifactId>${artifact}</artifactId>\n  <version>${version}</version>\n</dependency>`,
  },
  {
    id: "kotlin", label: "Kotlin", name: "Gradle Kotlin",
    repositoryHint: gradleHint("build.gradle.kts"),
    dependencyHint: "Goes inside dependencies { } in build.gradle.kts.",
    repository: (source) => `maven("${source.url}")${source.public ? "" : ` {\n${gradleLogin}\n}`}`,
    dependency: ({ group, artifact, version }) => `implementation("${group}:${artifact}:${version}")`,
  },
  {
    id: "groovy", label: "Groovy", name: "Gradle Groovy",
    repositoryHint: gradleHint("build.gradle"),
    dependencyHint: "Goes inside dependencies { } in build.gradle.",
    repository: (source) => source.public ? `maven { url = '${source.url}' }` :
      `maven {\n    url = '${source.url}'\n${gradleLogin}\n}`,
    dependency: ({ group, artifact, version }) => `implementation '${group}:${artifact}:${version}'`,
  },
  {
    id: "sbt", label: "sbt", name: "sbt",
    repositoryHint: "Goes in build.sbt.",
    dependencyHint: "Goes in build.sbt.",
    repository: (source) => `resolvers += "jarshelf-${source.name}" at "${source.url}"${source.public ? "" :
      `\ncredentials += Credentials("${project.name}", "${location.hostname}", sys.env("JARSHELF_USER"), sys.env("JARSHELF_SECRET"))`}`,
    dependency: ({ group, artifact, version }) => `libraryDependencies += "${group}" % "${artifact}" % "${version}"`,
  },
];

function savedTool() {
  try {
    const saved = localStorage.getItem(storageKey);
    return tools.some(({ id }) => id === saved) ? saved : tools[0].id;
  } catch {
    return tools[0].id;
  }
}

const block = (label: string, hint: string, text: string) =>
  `<div class="snip"><div class="wrap split"><h3 class="section-h">${label}</h3>${copy(text)}</div>
<pre class="raw">${esc(text)}</pre><p class="hint">${esc(hint)}</p></div>`;

function privateHint(tool: Tool, repo: string) {
  return tool.id === "maven" ?
    ` This repository is private, so add a server with the id jarshelf-${repo} and a read token to settings.xml.` :
    " This repository is private, so set JARSHELF_USER and JARSHELF_SECRET to a token that can read it.";
}

export function snippets(repo: { name: string; public: boolean }, dependency?: Dependency) {
  const current = savedTool();
  const source = { ...repo, url: location.origin + "/" + assetPath(repo.name) };
  const tabs = tools.map(({ id, label, name }) =>
    `<button type="button" class="chip" data-action="tool" data-tool="${id}" aria-label="${name}" aria-pressed="${id === current}">${label}</button>`).join("");
  const bodies = tools.map((tool) => `<div class="stack" data-tool-body="${tool.id}"${tool.id === current ? "" : " hidden"}>
${block("Repository", tool.repositoryHint + (repo.public ? "" : privateHint(tool, repo.name)), tool.repository(source))}
${dependency ? block("Dependency", tool.dependencyHint, tool.dependency(dependency)) : ""}</div>`).join("");
  return `<div class="tools" role="group" aria-label="Build tool">${tabs}</div>${bodies}`;
}

export function chooseTool(root: HTMLElement, id: string) {
  root.querySelectorAll<HTMLElement>("[data-tool]").forEach((tab) => tab.setAttribute("aria-pressed", String(tab.dataset.tool === id)));
  root.querySelectorAll<HTMLElement>("[data-tool-body]").forEach((body) => { body.hidden = body.dataset.toolBody !== id; });
  try {
    localStorage.setItem(storageKey, id);
  } catch {
    // Storage can be blocked. The choice then lasts until the next page.
  }
}

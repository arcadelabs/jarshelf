import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { localWorker } from "../../scripts/local-worker.mjs";

process.chdir(fileURLToPath(new URL("../..", import.meta.url)));
const exec = promisify(execFile);
const cache = resolve(".wrangler/compat-cache");
await mkdir(cache, { recursive: true });
const work = await mkdtemp(resolve(cache, "run-"));

function executable(binary, flag, pattern) {
  try {
    return pattern.test(execFileSync(binary, [flag], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  } catch {
    return false;
  }
}

async function run(bin, args, cwd, env = {}) {
  try {
    await exec(bin, args, {
      cwd, env: { ...process.env, TMPDIR: work, TMP: work, TEMP: work, ...env },
      maxBuffer: 2_000_000,
    });
  } catch (error) {
    throw new Error(`${bin} failed:\n${error.stdout?.slice(-4500) ?? ""}\n${error.stderr?.slice(-4500) ?? ""}`);
  }
}

async function javaProject(path) {
  await mkdir(resolve(path, "src/main/java/dev/jarshelf"), { recursive: true });
  await writeFile(resolve(path, "src/main/java/dev/jarshelf/Fixture.java"),
    "package dev.jarshelf; public class Fixture { public static int value() { return 42; } }\n");
}

function repoFor(version) {
  return version.endsWith("-SNAPSHOT") ? "snapshots" : "releases";
}

let worker;
try {
  worker = await localWorker();
  const setup = await fetch(worker.url + "/setup", {
    method: "POST", body: new URLSearchParams({ secret: "local-tests-fake-setup-secret" }),
  });
  assert.equal(setup.status, 201, await setup.clone().text());
  const credentials = (await setup.text()).match(/<pre>(admin:[\w-]{43})<\/pre>/)?.[1];
  assert.ok(credentials);
  const authorization = "Basic " + Buffer.from(credentials).toString("base64");
  const mode = process.argv[2] ?? "all";

  if (mode === "all" || mode === "upload") {
    for (const [size, expected] of [[60_000_000, 201], [101_000_000, 413]]) {
      const chunk = Buffer.alloc(64 * 1024);
      const body = Readable.from((function* () {
        for (let offset = 0; offset < size; offset += chunk.length) {
          yield chunk.subarray(0, Math.min(size - offset, chunk.length));
        }
      })());
      const url = worker.url + "/releases/dev/jarshelf/large/1.0/large-1.0.jar";
      const response = await fetch(url + (expected === 413 ? ".asc" : ""), {
        method: "PUT", body, duplex: "half",
        headers: { Authorization: authorization, "Content-Length": String(size) },
      });
      assert.equal(response.status, expected, await response.text());
      if (expected === 201) {
        assert.equal((await fetch(url, { method: "HEAD" })).headers.get("content-length"), String(size));
        assert.equal((await fetch(url + ".sha512")).status, 404);
      }
      console.log(`${size / 1_000_000} MB upload returned ${expected}`);
    }
  }

  if (["all", "clients", "maven", "gradle8", "gradle9"].includes(mode)) {
    const jdk = executable("javac", "-version", /javac \d+/);
    const maven = process.env.MAVEN_BIN ?? "mvn";
    const gradles = [8, 9].map((major) => [major, process.env[`GRADLE_${major}_BIN`] ?? "gradle"]);
    if (!jdk) console.log("SKIP Maven and Gradle (local JDK required)");
    if (jdk && ["all", "clients", "maven"].includes(mode)) {
      if (!executable(maven, "-v", /Maven 3\.9\./)) console.log("SKIP Maven (3.9.x required)");
      else await mavenCompat(maven, worker.url, credentials);
    }
    for (const [major, binary] of gradles) {
      if (!jdk) break;
      if (mode.startsWith("gradle") && mode !== "gradle" + major) continue;
      if (!executable(binary, "--version", new RegExp(`Gradle ${major}\\.`))) {
        console.log(`SKIP Gradle ${major} (set GRADLE_${major}_BIN)`);
        continue;
      }
      await gradleCompat(major, binary, worker.url, credentials);
    }
  }
} finally {
  await worker?.close();
  await rm(work, { recursive: true, force: true });
}

async function mavenCompat(binary, url, credentials) {
  const settings = resolve(work, "settings.xml");
  const password = credentials.split(":")[1];
  await writeFile(settings, `<settings><servers><server><id>jarshelf</id>
    <username>admin</username><password>${password}</password></server></servers></settings>`, { mode: 0o600 });
  const args = ["-B", "-ntp", "-s", settings, `-Djava.io.tmpdir=${work}`,
    `-Dmaven.repo.local=${resolve(cache, "maven-producer")}`];
  const producer = resolve(work, "maven-producer");
  const consumer = resolve(work, "maven-consumer");
  await javaProject(producer);
  await mkdir(consumer);
  const start = '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>';
  const identity = "<groupId>dev.jarshelf.compat</groupId><artifactId>maven-fixture</artifactId>";
  await writeFile(resolve(producer, "pom.xml"), start + identity +
    "<version>${revision}</version><properties><maven.compiler.release>17</maven.compiler.release></properties></project>");
  const builds = ["1.0", "2.0-SNAPSHOT", "2.0-SNAPSHOT"];
  for (const version of builds) {
    const repository = url + "/" + repoFor(version);
    await run(binary, [...args, `-Drevision=${version}`, `-DaltDeploymentRepository=jarshelf::${repository}`, "deploy"], producer);
    console.log(`Maven deployed ${version}`);
  }
  await writeFile(resolve(consumer, "pom.xml"), start + identity.replace("maven-fixture", "consumer") + `<version>1</version>
    <repositories><repository><id>releases</id><url>${url}/releases</url></repository>
    <repository><id>snapshots</id><url>${url}/snapshots</url>
    <snapshots><enabled>true</enabled><updatePolicy>always</updatePolicy></snapshots></repository></repositories></project>`);
  for (const version of new Set(builds)) {
    await run(binary, [...args, `-Dmaven.repo.local=${resolve(work, "maven-consumer-cache")}`,
      "org.apache.maven.plugins:maven-dependency-plugin:3.9.0:copy",
      `-Dartifact=dev.jarshelf.compat:maven-fixture:${version}:jar`, `-DoutputDirectory=${resolve(consumer, "resolved")}`],
    consumer);
    console.log(`Maven resolved ${version} in a clean consumer`);
  }
}

async function gradleCompat(major, binary, url, credentials) {
  const produce = async (version, job) => {
    const path = resolve(work, `gradle-${major}-${job}`);
    await javaProject(path);
    await writeFile(resolve(path, "settings.gradle"), `rootProject.name = 'gradle${major}-fixture'\n`);
    await writeFile(resolve(path, "build.gradle"), `
plugins { id 'java'; id 'maven-publish' }
group = 'dev.jarshelf.compat'
version = '${version}'
publishing {
  publications { fixture(MavenPublication) { from components.java } }
  repositories {
    maven {
      url = uri('${url}/${repoFor(version)}')
      allowInsecureProtocol = true
      credentials { username = 'admin'; password = System.getenv('JARSHELF_TEST_PASSWORD') }
    }
  }
}
`);
    await run(binary, ["--no-daemon", "--console=plain", "publish"], path, {
      GRADLE_USER_HOME: resolve(cache, "gradle-producer-" + major),
      JARSHELF_TEST_PASSWORD: credentials.split(":")[1],
      JAVA_TOOL_OPTIONS: `-Djava.io.tmpdir=${work}`,
    });
    console.log(`Gradle ${major} published ${version}`);
  };
  await produce("1.0", "release");
  await produce("2.0-SNAPSHOT", "snapshot-one");
  await produce("2.0-SNAPSHOT", "snapshot-two");
  await Promise.all([produce("3.0", "parallel-one"), produce("4.0", "parallel-two")]);
  const metadata = await (await fetch(`${url}/releases/dev/jarshelf/compat/gradle${major}-fixture/maven-metadata.xml`)).text();
  assert.ok(metadata.includes("<version>3.0</version>") && metadata.includes("<version>4.0</version>"), metadata);
  console.log(`Gradle ${major} parallel versions are present in artifact metadata`);

  const path = resolve(work, `gradle-${major}-consumer`);
  await mkdir(path);
  await writeFile(resolve(path, "settings.gradle"), "rootProject.name = 'consumer'\n");
  await writeFile(resolve(path, "build.gradle"), `
repositories {
  maven { url = uri('${url}/releases'); allowInsecureProtocol = true }
  maven { url = uri('${url}/snapshots'); allowInsecureProtocol = true }
}
configurations { release; snapshot }
dependencies {
  release 'dev.jarshelf.compat:gradle${major}-fixture:1.0'
  snapshot 'dev.jarshelf.compat:gradle${major}-fixture:2.0-SNAPSHOT'
}
tasks.register('resolveAll') {
  doLast {
    [configurations.release, configurations.snapshot].each { resolved ->
      assert resolved.singleFile.name.endsWith('.jar')
    }
  }
}
`);
  await run(binary, ["--no-daemon", "--console=plain", "--refresh-dependencies", "resolveAll"], path, {
    GRADLE_USER_HOME: resolve(work, `gradle-consumer-${major}`),
    JAVA_TOOL_OPTIONS: `-Djava.io.tmpdir=${work}`,
  });
  console.log(`Gradle ${major} resolved the release and snapshot in a clean consumer`);
}

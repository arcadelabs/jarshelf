import { execFile, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { localWorker } from "../../scripts/local-worker.mjs";

process.chdir(fileURLToPath(new URL("../..", import.meta.url)));
const gradle = process.env.GRADLE_9_BIN ?? "gradle";
try {
  execFileSync("javac", ["-version"], { stdio: "ignore" });
  execFileSync(gradle, ["--version"], { stdio: "ignore" });
} catch {
  console.log("SKIP Paper build (JDK and Gradle required)");
  process.exit(0);
}

const parent = resolve(".wrangler");
await mkdir(parent, { recursive: true });
const project = await mkdtemp(resolve(parent, "paper-"));
let worker;
try {
  worker = await localWorker({
    seed: `UPDATE group_members SET position = position + 1 WHERE repo = 'public' AND member = 'central';
      INSERT INTO repos (name, kind, policy, public, upstream_url, allow_groups)
      VALUES ('paper', 'proxy', 'mixed', 1, 'https://repo.papermc.io/repository/maven-public',
        '["io.papermc","net.md-5","com.mojang"]');
      INSERT INTO group_members VALUES ('public', 'paper', 2);`,
  });
  await mkdir(resolve(project, "src/main/java/dev/jarshelf"), { recursive: true });
  await mkdir(resolve(project, "src/main/resources"), { recursive: true });
  await writeFile(resolve(project, "src/main/java/dev/jarshelf/Fixture.java"), `package dev.jarshelf;
import org.bukkit.plugin.java.JavaPlugin;
public final class Fixture extends JavaPlugin {}`);
  await writeFile(resolve(project, "src/main/resources/plugin.yml"),
    "name: JarshelfFixture\nmain: dev.jarshelf.Fixture\nversion: 1.0\napi-version: '1.21'\n");
  await writeFile(resolve(project, "settings.gradle"), "rootProject.name = 'paper-fixture'\n");
  await writeFile(resolve(project, "build.gradle"), `
plugins { id 'java' }
repositories { maven { url = uri('${worker.url}/public'); allowInsecureProtocol = true } }
dependencies { compileOnly 'io.papermc.paper:paper-api:1.21.4-R0.1-SNAPSHOT' }
`);
  const { stdout } = await promisify(execFile)(gradle, ["--no-daemon", "--console=plain", "build"], {
    cwd: project,
    env: {
      ...process.env,
      GRADLE_USER_HOME: resolve(project, "gradle-home"),
      JAVA_TOOL_OPTIONS: `-Djava.io.tmpdir=${project}`,
      TMPDIR: project,
    },
    maxBuffer: 2_000_000,
  });
  console.log(stdout.trim());
} catch (error) {
  console.error(error.stdout?.toString().slice(-3000) ?? "");
  console.error(error.stderr?.toString().slice(-6500) ?? error);
  process.exitCode = 1;
} finally {
  await worker?.close();
  await rm(project, { recursive: true, force: true });
}

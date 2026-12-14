# Jarshelf

Jarshelf is a self-hosted Maven repository manager that runs on Cloudflare's free Workers plan.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Farcadelabs%2Fjarshelf)

## First-run setup

1. Click **Deploy to Cloudflare**. Wrangler uses R2 for files, D1 for the index, and two Durable Object bindings.
2. Generate two different strings with `openssl rand -hex 32`. Set one as `SETUP_SECRET` and the other as `SESSION_SECRET`.
3. Open `/setup` on your Worker. Enter your setup secret and copy the admin token when it appears.
4. Sign in and create a publisher token with write access to your project's group path in `releases` or `snapshots`. In build tools, the part before the colon is the username, and the part after it is the password.

The built-in repos are `releases`, `snapshots`, `private`, and the Maven Central proxy `central`. The `public` group searches `releases`, `snapshots`, then `central`. Add a separate proxy for repositories that aren't in Maven Central. [Configuration](docs/configuration.md)

[NEEDS: whether a fresh Cloudflare account requires a card to enable R2]

## Use it from Maven

Put this in your project's POM with your own hostname.

```xml
<distributionManagement>
  <repository>
    <id>jarshelf</id>
    <url>https://repo.example.com/releases</url>
  </repository>
  <snapshotRepository>
    <id>jarshelf</id>
    <url>https://repo.example.com/snapshots</url>
  </snapshotRepository>
</distributionManagement>
```

Keep the credentials in `~/.m2/settings.xml` or your CI secret store.

```xml
<settings>
  <servers>
    <server>
      <id>jarshelf</id>
      <username>${env.JARSHELF_USER}</username>
      <password>${env.JARSHELF_SECRET}</password>
    </server>
  </servers>
</settings>
```

Run `mvn deploy`. To install packages from Jarshelf, add `https://repo.example.com/public` under your project's `<repositories>`.

## Use it from Gradle

Add this to `build.gradle.kts` for a Java project.

```kotlin
plugins {
    java
    `maven-publish`
}

publishing {
    publications {
        create<MavenPublication>("java") {
            from(components["java"])
        }
    }
    repositories {
        maven {
            val repo = if (version.toString().endsWith("-SNAPSHOT")) "snapshots" else "releases"
            url = uri("https://repo.example.com/$repo")
            credentials {
                username = providers.environmentVariable("JARSHELF_USER").orNull
                password = providers.environmentVariable("JARSHELF_SECRET").orNull
            }
        }
    }
}
```

Run `./gradlew publish`. To consume packages, add `maven("https://repo.example.com/public")` to your repositories.

## Free-plan limits

- Cloudflare Workers Free allows 100,000 requests per account per UTC day. Every Maven request that runs the Worker counts, including cache hits. When the account runs out, Cloudflare rejects further Worker requests until midnight UTC. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- R2 Standard includes 10 GB-month, 1 million Class A operations and 10 million Class B operations per month. Jarshelf defaults to a 9 GB storage guard and returns `507` when it can't fit an upload. R2 can charge for account usage beyond its included allowance. [R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- The upload cap is 100 MB per file. Larger uploads get `413`. Maven and Gradle can upload their own checksums at any supported file size. [How checksums work](docs/limits.md)

## Moving from Reposilite

Create the destination repos first, then run the importer with a publisher token.

```sh
npx jarshelf import --from ./storage --to https://repo.example.com --token "$JARSHELF_TOKEN"
```

You can also use a Reposilite repository URL as the source. Existing files are skipped, and Jarshelf regenerates artifact metadata as versions arrive. [Migration steps](docs/migration.md)

## FAQ

**Why did a release upload return 409?** The version's file already exists. Publish a new version. Snapshot files can change.

**Can I read from a private repo?** Give the build token read access to the required path. For Maven, use a matching server ID in `settings.xml`. Gradle can use the same credentials block in its read repository.

**Why use a custom domain?** Jarshelf uses Cloudflare's edge cache for public immutable files on a custom domain. [Custom domain setup](docs/custom-domain.md)

**Can the demo share my production account?** Cloudflare counts dynamic requests to the resting page against that account. Use a separate account if you need the demo's requests isolated from production.

**Where are the API and backup commands?** See the [API reference](docs/api.md), [security model](docs/security.md) and [backup guide](docs/backup.md).

## License

[Apache-2.0](LICENSE). Contributions use the same license. There's no CLA.

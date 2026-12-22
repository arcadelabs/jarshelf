<p align="center">
  <img src="docs/images/cover.svg" alt="Jarshelf: a Maven repository on Cloudflare's free plan. A jar crate slides onto a shelf of releases, snapshots and central after ./gradlew publish." width="100%">
</p>

<p align="center">
  <a href="https://github.com/arcadelabs/jarshelf/actions/workflows/check.yml"><img src="https://github.com/arcadelabs/jarshelf/actions/workflows/check.yml/badge.svg" alt="GitHub Actions check workflow status"></a>
  <a href="https://www.npmjs.com/package/jarshelf"><img src="https://img.shields.io/npm/v/jarshelf" alt="npm version of jarshelf"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/Cloudflare%20Workers-free%20plan-F38020" alt="Runs on Cloudflare Workers, free plan">
</p>

# Jarshelf

Jarshelf is an open-source Maven repository manager that runs on Cloudflare's free Workers plan, so you can publish and consume your own jars from Maven and Gradle without renting a server. It keeps files in R2 and the index in D1, comes with a dashboard, scoped tokens and a Maven Central proxy, and deploys from one button. Try the [live demo](https://jarshelf.arcadelabs.in) first if you want to see it before you set anything up.

<p align="center">
  <a href="https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Farcadelabs%2Fjarshelf"><img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare"></a>
</p>

## What you get

| Feature | What it does |
| --- | --- |
| Hosted repos | Release, snapshot or mixed policy. Public or private. `releases`, `snapshots` and `private` are built in. |
| Maven Central proxy | The built-in `central` repo. Add more proxies for other upstreams, with allow and block lists and an optional upstream secret. |
| Groups | The `public` group searches `releases`, `snapshots`, then `central`. A group can have up to ten members. |
| Scoped tokens | Read, write and manage roles, limited by repository and path prefix. Tokens can expire or be revoked. The database only stores their SHA-256 digest. |
| Dashboard | Browse repos and files, search, manage tokens and settings. Sessions last 12 hours. |
| Latest version API and badges | JSON endpoints for the latest version, plus a public SVG badge for any artifact. |
| Storage guard | Defaults to 9 GB and returns `507` when an upload won't fit. Retention can be set per repo. |
| Checksums | Stores the ones Maven and Gradle upload. Missing ones are computed on demand up to 2 MB. |
| Audit log and alerts | Deploys, deletes, logins, token and settings changes are logged for 90 days. Optional Discord and signed HTTPS webhooks. |
| Reposilite importer | `npx jarshelf import` moves files over and skips ones that already exist. |
| Custom domain caching | Public immutable files are served from Cloudflare's edge cache on a custom domain. |

## How it works

<p align="center">
  <img src="docs/images/how-it-works.svg" alt="Request flow: client, Worker token and path checks, then hosted (Durable Object serializes metadata, R2 files, D1 index) or proxy (fetch from Maven Central, check sha1, cache in R2). public searches releases, snapshots, central." width="100%">
</p>

Your build tool talks to a single Worker. File bytes go to R2, repos, permissions, token hashes and artifact versions go to D1, and two Durable Object bindings handle the rest. Releases are written once with a conditional R2 write, so a published version can't be overwritten. Snapshot files and metadata can change.

## First-run setup

1. Click **Deploy to Cloudflare**. Wrangler uses R2 for files, D1 for the index, and two Durable Object bindings.
2. Generate two different strings with `openssl rand -hex 32`. Set one as `SETUP_SECRET` and the other as `SESSION_SECRET`.
3. Open `/setup` on your Worker. Enter your setup secret and copy the admin token when it appears.
4. Sign in and create a publisher token with write access to your project's group path in `releases` or `snapshots`. In build tools, the part before the colon is the username, and the part after it is the password.

The built-in repos are `releases`, `snapshots`, `private`, and the Maven Central proxy `central`. The `public` group searches `releases`, `snapshots`, then `central`. Add a separate proxy for repositories that aren't in Maven Central. [Configuration](docs/configuration.md)

Cloudflare may ask you to add a card before it turns R2 on, even on the free plan. Nothing is charged while you stay inside the free limits.

## Using it from Gradle and Maven

Swap `repo.example.com` for your own hostname.

### Maven

Put this in your project's POM.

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

### Gradle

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

## Free plan limits

<p align="center">
  <img src="docs/images/free-plan.svg" alt="Cloudflare free plan limits: Workers 100k requests a day shared across the account, Durable Objects 100k requests a day, R2 10 GB, D1 5 GB. The demo stops at 15k requests a day and shows a resting page." width="100%">
</p>

- Cloudflare Workers Free allows 100,000 requests per account per UTC day. Every Maven request that runs the Worker counts, including cache hits. When the account runs out, Cloudflare rejects further Worker requests until midnight UTC. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- R2 Standard includes 10 GB-month, 1 million Class A operations and 10 million Class B operations per month. Jarshelf defaults to a 9 GB storage guard and returns `507` when it can't fit an upload. R2 can charge for account usage beyond its included allowance. [R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- The upload cap is 100 MB per file. Larger uploads get `413`. Maven and Gradle can upload their own checksums at any supported file size. [How checksums work](docs/limits.md)

**About the demo.** The demo at [jarshelf.arcadelabs.in](https://jarshelf.arcadelabs.in) shares one Cloudflare account's 100k Worker requests a day with other Workers, so it can't reserve any of that for itself. Past 15k requests in a UTC day it shows a resting page instead of live data. That page still comes from the Worker, so each view still counts as a Worker request. If you run your own demo next to production, use a separate account so the two don't eat each other's allowance.

## Moving from Reposilite

Create the destination repos first, then run the importer with a publisher token.

```sh
npx jarshelf import --from ./storage --to https://repo.example.com --token "$JARSHELF_TOKEN"
```

You can also use a Reposilite repository URL as the source. Existing files are skipped, and Jarshelf regenerates artifact metadata as versions arrive. If an import is interrupted, run it again with the same arguments. Token settings, permissions, proxy rules and download stats don't come across. [Migration steps](docs/migration.md)

## Docs

| Page | Covers |
| --- | --- |
| [Configuration](docs/configuration.md) | Local development, Worker secrets, repos and groups, deployment environments |
| [Updating](docs/updating.md) | Getting a new version, rollback, automatic deploys |
| [API](docs/api.md) | Maven protocol, latest-version endpoints, badges, health check |
| [Security](docs/security.md) | Tokens, sessions, path checks, audit log, outbound webhooks |
| [Limits](docs/limits.md) | Checksums and the free-plan account budgets |
| [Custom domain](docs/custom-domain.md) | Adding your hostname and edge caching |
| [Backup](docs/backup.md) | Backing up and restoring R2 and D1 |
| [Migration](docs/migration.md) | Moving from Reposilite |

## License

[Apache-2.0](LICENSE). Contributions use the same license. There's no CLA.

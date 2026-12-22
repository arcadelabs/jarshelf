# Configuration

## Local development

Use Node 22.14 or newer. Copy `.dev.vars.example` to `.dev.vars` and set unique setup and session secrets.

```sh
npm ci
npm run db:local
npm run dev
```

Open `http://127.0.0.1:8787/setup`. Wrangler provisions local R2, D1 and Durable Object state. `npm test` uses fresh local state.

The compatibility checks use a local JDK, Maven 3.9.x and Gradle 8.x and 9.x. Set `MAVEN_BIN`, `GRADLE_8_BIN` and `GRADLE_9_BIN` when the executables aren't on PATH. `npm run test:compat` covers the real publishing clients and upload limit. `npm run test:compat:paper` compiles a Paper plugin with `/public` as its only repository.

## Worker secrets

| Secret | Purpose |
| --- | --- |
| `SETUP_SECRET` | One-time admin bootstrap |
| `SESSION_SECRET` | Signs 12-hour browser sessions |
| `DISCORD_WEBHOOK_URL` | Optional Discord deploy alerts |
| `OUTBOUND_WEBHOOK_URL` | Optional HTTPS deploy event endpoint |
| `OUTBOUND_WEBHOOK_SECRET` | HMAC key for outgoing events |
| `UPSTREAM_*` | Optional upstream Authorization header, such as `Basic ...` |
| `DEMO_SANDBOX_TOKEN` | Demo only. The 43-character base64url sandbox credential is public on the demo's sign-in page |

Use Cloudflare's secret controls. Generate independent credentials with `openssl rand -hex 32`. For the sandbox token, use the 43-character output of `openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n'`.

## Repositories

- Hosted repos have a release, snapshot or mixed policy. New repos can be public or private.
- Proxy repos take an HTTPS upstream URL and can reference an `UPSTREAM_*` secret. Allow and block lists use dotted group prefixes. Block rules take precedence. Metadata defaults to 30 minutes and upstream misses default to 10 minutes. The proxy cache shares 3 GB by default.
- Groups search up to ten hosted or proxy members in order. They return the first matching file, including metadata. Private members require the caller's read permission.

Administration is available in the dashboard. The **Limits and retention** card has the storage cap and default snapshot policy. Each hosted repo can override retention and adjust deploy alerts.

## Deployment environments

The Deploy button uses the default config. It provisions bindings, then runs the package's `deploy` script. That script applies remote D1 migrations before uploading the Worker. For manual deployment, provision and wire up D1 and configure the required secrets first. To move to a new version later, see [Updating](updating.md).

The `production` and `demo` Wrangler environments have different Worker names and resource bindings. The included domains belong to ArcadeLabs. Set your own hostname before using an environment. `npm run deploy -- --env production` selects the production resources. The demo mode creates a small fixture repo and a public sandbox. It disables proxying and outbound webhooks. Use a different Cloudflare account when you need its request allowance isolated.

For an npm release, configure npm trusted publishing for `npm-publish.yml`. Set the repository variable `NPM_PUBLISH_ENABLED` to `true` and run the workflow against the release tag. The workflow's OIDC permission is scoped to its publish job. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

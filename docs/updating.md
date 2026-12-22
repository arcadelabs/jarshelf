# Updating

The dashboard's settings page shows the version you're running and the latest one on npm. To find the latest, your Worker asks `registry.npmjs.org` (cached for an hour, no user data).

## What an update does

The deploy applies new D1 migrations first, then uploads the Worker. Your files, database, tokens and secrets stay. Plain variables you added in the Cloudflare dashboard don't, unless you set `"keep_vars": true` in `wrangler.jsonc`. Settings like observability come from `wrangler.jsonc` too.

Back up first if the data matters. [Backup](backup.md)

To roll back the Worker:

```sh
npx wrangler rollback
```

That doesn't undo D1 migrations, so older code runs against the newer schema. If you deploy with Workers Builds, the next push replaces the rollback.

## You cloned arcadelabs/jarshelf

```sh
npm run update
```

Add `-- --env production` if that's how you deploy. It stops if you have uncommitted changes, so commit your `wrangler.jsonc` edits first. Then it gets `main`, merges it, runs `npm ci` and deploys. It never pushes, resets or forces anything.

If there's a conflict it tells you which files. Fix them, `git add` them, `git commit`, then `npm ci && npm run deploy`.

## You used the Deploy to Cloudflare button

Cloudflare made a separate repository in your GitHub or GitLab account. It isn't a fork, so there's no "Sync fork" button. Clone **your** repository, then:

```sh
npm ci
npx wrangler login
npm run update
git push
```

The first run links your copy to the Jarshelf commit it came from. That adds a merge commit and changes no files. After that it merges the new version and keeps your names and IDs in `wrangler.jsonc`. `git push` keeps your repository, and Workers Builds, on the same version.

There's no one-click GitHub Actions updater. The button's copies don't get `.github/workflows`, and the default Actions token can't push changes to workflow files.

## Your copy doesn't have `npm run update` yet

Versions up to 0.1.1 don't ship the script. A plain clone can just `git pull`, `npm ci` and `npm run deploy` this once. A button copy can borrow the script:

```sh
git fetch https://github.com/arcadelabs/jarshelf.git main
git show FETCH_HEAD:scripts/update.mjs > .git/update.mjs
node .git/update.mjs
git push
```

## Automatic deploys with Workers Builds

Button installs already have this. To add it to a Worker you deployed by hand:

1. In the Cloudflare dashboard open **Workers & Pages**, pick your Worker, then **Settings → Builds → Connect**.
2. Pick your repository and `main` as the production branch. The Worker's name has to match `name` in `wrangler.jsonc`.
3. Leave the build command empty. Set the deploy command to `npm run deploy` (or `npm run deploy -- --env production`), not `npx wrangler deploy`, which skips migrations.
4. Turn off preview builds under **Branch control**.
5. Give the build's API token D1 access: **My Profile → API Tokens**, edit the token Builds uses and add **Account → D1 → Edit**.

Every push to `main` now goes live. If a build fails at the migration step with error 10000, check step 5.

[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) · [Build configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

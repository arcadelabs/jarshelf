# Move from Reposilite

1. Create matching hosted repositories in Jarshelf with the right release, snapshot or mixed policy.
2. Create a path-scoped token with write access. Put it in `JARSHELF_TOKEN` if you want to keep it out of shell arguments.
3. Run the importer. Point the source to the storage root and the target to the Worker root, or point both at a single repository.

```sh
npx jarshelf import --from ./storage --to https://repo.example.com
npx jarshelf import --from ./storage/releases --to https://repo.example.com/releases
npx jarshelf import --from https://old.example.com/releases --to https://repo.example.com/releases
```

The URL source uses Reposilite's details API to discover files. For a private source, set `JARSHELF_SOURCE_TOKEN` to its Basic credentials in `name:secret` form. The source needs to report the byte length of files. Only HTTPS and loopback HTTP URLs are allowed.

The importer processes versions in Maven order, streams files, and skips ones already present. It sends snapshot metadata from the source and lets Jarshelf generate artifact metadata. If you interrupt an import, run it again with the same arguments. The importer doesn't move token settings, permissions, proxy rules, or historical download stats.

To regenerate artifact metadata from the Jarshelf index, use an admin token.

```sh
npx jarshelf rebuild --to https://repo.example.com --repo releases
npx jarshelf rebuild --to https://repo.example.com --repo releases --artifact dev/example/widget
```

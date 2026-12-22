# API

## Maven protocol

`GET` and `HEAD` read files at `/<repo>/<maven path>`, including checksums. File GET supports byte ranges and ETags. A trailing slash returns a directory listing. Add `?format=json` for its JSON form.

`PUT` streams a file with a known Content-Length. Release collisions return `409`. `DELETE` requires write permission for the target path. Private reads and writes accept Basic credentials or `Authorization: Bearer name:secret`.

## Latest versions and badges

These endpoints use the hosted artifact index.

| Method and path | Result |
| --- | --- |
| `GET /api/maven/latest/version/<repo>/<group path>/<artifact>` | JSON with `version` and `snapshot` |
| `GET /api/maven/latest/details/<repo>/<group path>/<artifact>` | File type and name |
| `GET /api/maven/latest/file/<repo>/<group path>/<artifact>` | Redirect to the jar |
| `GET /api/badge/latest/<repo>/<group path>/<artifact>` | Public SVG |
| `POST /api/maven/rebuild` | Admin metadata rebuild, with JSON `repo` and optional `artifact` and `after` |

`filter` matches a literal version prefix. Use `type=release` or `type=snapshot` to restrict candidates, or `type=raw` for text on the version route. File and details default to jars and accept `classifier` and `extension`. The SVG endpoint accepts a `name` and a named color or six-digit hex `color`.

Badge URL for `dev.example:widget`

```text
https://repo.example.com/api/badge/latest/releases/dev/example/widget
```

## Dashboard

The dashboard fetches JSON through `/api/overview`, `/api/repositories`, `/api/browse`, `/api/file`, `/api/artifact`, `/api/search`, `/api/tokens`, and `/api/settings`. Use `repo` and `path` query parameters for browse, file and artifact requests. Search uses `q`. Browse also returns `artifact` with a `path` and `version` when the folder belongs to one, and `null` otherwise. The dashboard sends a signed cookie and includes `x-csrf` on writes.

`GET /api/health` returns the version and D1 and R2 status. An unavailable binding returns `503`.

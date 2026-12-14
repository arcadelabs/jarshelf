# Security model

Jarshelf issues random 32-byte tokens. D1 stores the SHA-256 digest. A token can expire or be revoked. Access is scoped by repository and path prefix, with read, write and manage roles. Admin tokens cover all repositories. Use a separate publisher token for each build system.

Maven clients send Basic auth. Scripts can use `Authorization: Bearer name:secret`. Required authentication returns a Basic challenge. Invalid credentials are sampled in the audit log and counted per IP in a Durable Object. Twenty failures in ten minutes trigger a fifteen-minute cooldown.

The web UI exchanges a manage or admin token for a signed 12-hour cookie. The cookie is HttpOnly, Secure and SameSite=Strict. API writes from the UI check the origin and the CSRF header. Revocation also ends the token's dashboard access. Setup uses its own secret and closes permanently after the first admin is created.

Paths are decoded once and checked before repository lookup and object access. Each segment allows letters, digits, dots, underscores, hyphens, plus signs and tildes. Dot and empty segments are rejected, except for the directory marker on reads. Cloudflare can canonicalize paths before they reach the Worker. The Worker checks the path it receives. [Cloudflare URL normalization](https://developers.cloudflare.com/rules/normalization/)

Releases use a conditional R2 write. Snapshot files and Maven metadata can change. Browser downloads use an explicit content-type list. Other file types are attachments. The dashboard's CSP allows only its own origin, and private repo responses use `private, no-store`.

Outbound hooks use HTTPS and don't follow redirects. Generic deploy requests carry an HMAC-SHA256 signature of the raw body in `X-Jarshelf-Signature` and an event ID in `X-Jarshelf-Event`. Receivers can deduplicate on the latter. Deploy, delete, login, token, quota, and settings events go in the audit log. Hourly maintenance prunes entries older than 90 days.

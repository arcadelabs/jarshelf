# Custom domain

Add a custom domain under the Worker's **Settings → Domains & Routes**. The hostname must be in a Cloudflare zone on the account. Workers can create the necessary DNS record and TLS certificate for the custom domain. [Cloudflare custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

For a Wrangler environment, set its route to the hostname and use `"custom_domain": true`. Use the same hostname in Maven, Gradle, badges and CLI commands.

Jarshelf fills the Cloudflare edge cache for public immutable hosted files on the custom domain. Repository and permission checks still run on requests to the Worker. CDN hits reduce R2 reads. Cache entries are local to a datacenter. [Workers Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

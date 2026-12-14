# Checksum limits

Jarshelf stores checksum files from Maven and Gradle. If a checksum is missing, Jarshelf computes it on demand for artifacts up to 2 MB. For larger artifacts it returns 404 for the missing checksum. Uploads stream into R2, which supplies the MD5 used to verify the client’s .md5 sidecar. Jarshelf checks SHA1 sidecars too. Large SHA1 checks use R2 and need temporary space under the storage cap.

The 2 MB cutoff stays in effect pending a free-plan CPU measurement. `scripts/benchmark/` contains a separate, authenticated DigestStream Worker and a client for 1, 5, 20 and 50 MB payloads. The client reports wall time. Use the corresponding `$workers.cpuTimeMs` measurements in [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) for the CPU result.

[NEEDS: DigestStream CPU measurements from a deployed free Worker]

## Account budgets

Workers Free includes 100,000 requests per UTC day and 10 ms of CPU per HTTP request. The request body limit on a Free zone is 100 MB. Groups have up to ten members. Each proxy can fetch the file and its SHA1 within the group lookup’s shared subrequest budget. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

R2 Standard includes 10 GB-month of storage, 1 million Class A operations and 10 million Class B operations per month. The default 9 GB Jarshelf guard leaves room in the account. D1 Free includes 5 million rows read per day, 100,000 written per day, and 5 GB of total storage. Download statistics count successful full artifact GETs and flush D1 aggregates hourly. [R2 pricing](https://developers.cloudflare.com/r2/pricing/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)

The demo shares the account’s 100,000 daily Worker requests. It stops serving dynamic data after 15,000 requests in one UTC day. That cap protects storage and Durable Object work. Each resting request still counts as one Worker request. Static assets served directly by Cloudflare bypass the Worker. [Static asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

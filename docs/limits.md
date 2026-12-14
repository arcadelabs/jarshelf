# Checksum limits

Jarshelf stores checksum files from Maven and Gradle. If a checksum is missing, Jarshelf computes it on demand for artifacts up to 2 MB. For larger artifacts it returns 404 for the missing checksum. Uploads stream into R2, which supplies the MD5 used to verify the client's .md5 sidecar.

The 2 MB cutoff stays in effect pending a free-plan CPU measurement. `scripts/benchmark/` contains a separate, authenticated DigestStream Worker and a client for 1, 5, 20 and 50 MB payloads. The client reports wall time. Use the corresponding `$workers.cpuTimeMs` measurements in [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) for the CPU result.

[NEEDS: DigestStream CPU measurements from a deployed free Worker]

# Back up and restore

Back up both R2 and D1. R2 holds artifact bytes. D1 holds repos, permissions, token hashes, settings, artifact versions, and audit history. Take the two backups while publishes and admin writes are paused when you need a matching point in time.

1. Create a bucket-scoped read token in R2. In `rclone config`, pick S3 and the Cloudflare provider. Set the endpoint to `https://<account-id>.r2.cloudflarestorage.com`, using the endpoint shown for your R2 jurisdiction. [rclone's Cloudflare R2 provider](https://rclone.org/s3/#cloudflare-r2)
2. Copy the bucket to a dated backup folder and export D1. Substitute your bucket name and environment.

```sh
rclone copy r2:jarshelf-bucket ./backups/jarshelf/objects
npx wrangler d1 export DB --remote --output ./backups/jarshelf/database.sql
```

Protect the database export and keep it separate from public artifact downloads. It contains token hashes and audit data. Back up the Worker secrets separately in your secret store.

For a restore, set up separate R2 and D1 resources, restore the object keys and apply the SQL export to the restored database. Verify repository access, versions and checksums before switching the hostname. The hourly recount brings the storage guard up to the observed size. Proxy cache files can be repopulated from upstream. Reapply the secrets to the restored Worker. [D1 import and export](https://developers.cloudflare.com/d1/best-practices/import-export-data/)

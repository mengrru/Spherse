# Deploying `services/cloud` on Cloudflare Containers

This directory wraps the Go binary built by [../Dockerfile](../Dockerfile) with a thin Cloudflare Worker + Durable Object (`@cloudflare/containers`) so the service can run on Cloudflare Containers with zero changes to the Go HTTP/SSE server.

## Environments

| Environment | Worker Name | Custom Domain | Supabase Project |
|---|---|---|---|
| `dev` | `spherse-cloud-dev` | `https://api-dev.spherse.app` | `xgqluspkzcacfaazuynl.supabase.co` |
| `prod` | `spherse-cloud-prod` | `https://api.spherse.app` | `vrzbbifoxuyyvqknbrrj.supabase.co` |

Both environments are configured in [`wrangler.jsonc`](./wrangler.jsonc) with `custom_domain: true` routes, `CLOUD_AUTO_MIGRATE=false`, and `CLOUD_DB_MAX_CONNS=4`.

## Prerequisites

1. **Cloudflare Workers Paid plan** (required by Cloudflare Containers) with `spherse.app` zone active in the same Cloudflare account.
2. **Docker** running locally (Wrangler builds `../Dockerfile` for `linux/amd64` and pushes the image on `wrangler deploy`).
3. **Supabase** dev & prod projects:
   - Add `{PUBLIC_BASE_URL}/v1/auth/callback` to Supabase Dashboard → **Authentication → URL Configuration → Redirect URLs** (`https://api-dev.spherse.app/v1/auth/callback` for dev; `https://api.spherse.app/v1/auth/callback` for prod).
   - Use **Supavisor Transaction Pooler** (port `6543`, `sslmode=require`) for runtime `DATABASE_URL`.
   - Use a direct/session connection string for `MIGRATION_DATABASE_URL` when running SQL migrations.

## 1. Install Wrangler & Dependencies

This directory is intentionally outside the root npm workspace so monorepo installs do not pull Cloudflare tooling:

```bash
cd services/cloud/cloudflare
npm install
```

## 2. Configure Secrets (Per Environment)

Never put secrets into `wrangler.jsonc`. Upload them separately for `dev` and `prod`:

```bash
# Dev
npx wrangler secret put DATABASE_URL --env dev
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY --env dev
npx wrangler secret put SESSION_ENC_KEYS --env dev
npx wrangler secret put DEEPSEEK_API_KEY --env dev

# Prod
npx wrangler secret put DATABASE_URL --env prod
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY --env prod
npx wrangler secret put SESSION_ENC_KEYS --env prod
npx wrangler secret put DEEPSEEK_API_KEY --env prod
```

Optional pricing override:

```bash
npx wrangler secret put CLOUD_LLM_PRICING_JSON --env dev
npx wrangler secret put CLOUD_LLM_PRICING_JSON --env prod
```

Optional Space Cloud Sync object storage (Cloudflare R2 — all four `BLOB_S3_*` settings must be configured together, otherwise `/v1/spaces/*` stays disabled with `503`, and partial configuration fails fast at startup):

1. Create private R2 buckets `spherse-sync-dev` and `spherse-sync-prod` (public access disabled).
2. Configure R2 CORS on each bucket:
   - `AllowedOrigins`: `["https://dev.spherse.app", "http://localhost:5173"]` (dev), `["https://spherse.app"]` (prod)
   - `AllowedMethods`: `["GET", "PUT", "HEAD"]`
   - `AllowedHeaders`: `["Content-Type", "Content-Length", "x-amz-checksum-sha256"]`
   - `ExposeHeaders`: `["ETag"]`
3. Create per-bucket Object Read & Write API tokens and upload all four values (or put `BLOB_S3_ENDPOINT` / `BLOB_S3_BUCKET` in `wrangler.jsonc` vars and the credentials in secrets):

```bash
# Dev
npx wrangler secret put BLOB_S3_ENDPOINT --env dev
npx wrangler secret put BLOB_S3_BUCKET --env dev
npx wrangler secret put BLOB_S3_ACCESS_KEY_ID --env dev
npx wrangler secret put BLOB_S3_SECRET_ACCESS_KEY --env dev

# Prod
npx wrangler secret put BLOB_S3_ENDPOINT --env prod
npx wrangler secret put BLOB_S3_BUCKET --env prod
npx wrangler secret put BLOB_S3_ACCESS_KEY_ID --env prod
npx wrangler secret put BLOB_S3_SECRET_ACCESS_KEY --env prod
```

## 3. Run Database Migrations

Run the standalone migration binary once per environment before deploying schema changes:

```bash
cd services/cloud
MIGRATION_DATABASE_URL="postgres://..." go run ./cmd/migrate
```

## 4. Deploy

Ensure Docker is running, then deploy the target environment:

```bash
cd services/cloud/cloudflare
npm run deploy:dev
npm run deploy:prod
```

## 5. GitHub Actions CI/CD

- **Dev** (`.github/workflows/deploy-cloud-dev.yml`): runs on push to `dev` (when `services/cloud/**` changes) or `workflow_dispatch`.
- **Prod** (`.github/workflows/deploy-cloud-prod.yml`): runs on manual `workflow_dispatch`.

Required GitHub Actions configuration:
- Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (reused from Browser Prod Pages deploy), plus optional `CLOUD_MIGRATION_DATABASE_URL_DEV` / `CLOUD_MIGRATION_DATABASE_URL_PROD` to auto-run `cmd/migrate` before deploy.
- Frontend Repo Variables: `CLOUD_API_BASE_URL_DEV=https://api-dev.spherse.app`, `CLOUD_API_BASE_URL_PROD=https://api.spherse.app`.

## 6. Logs & Observability

`services/cloud` emits single-line structured JSON logs via Go `log/slog` to `stdout`, automatically carrying `request_id` and `cf_ray` (from Cloudflare's `CF-Ray` header), plus `llm request settled` summaries with token usage, cost, duration, and TTFT (never logging prompt/completion bodies, cookies, or tokens).

- **Live tail**: `npm run tail:dev` / `npm run tail:prod`
- **Dashboard (7-day retention)**: Cloudflare Dashboard → **Workers & Pages → Observability → Logs** → filter the `Containers` dataset by `request_id`, `cf_ray`, `user_id`, `level`, or `msg`.
- **Long-term retention / alerting**: Enable **Cloudflare Logpush** to R2 (archive) or Axiom / Better Stack / Grafana Cloud / Datadog, and alert on `level=ERROR`, `msg="credit settlement failed"`, or `msg="llm request settled with uncollected shortfall"`.
- **Adjusting verbosity**: Set `LOG_LEVEL` (`debug` | `info` | `warn` | `error`) in `wrangler.jsonc` and redeploy.

# Deploying `services/cloud` on Cloudflare Containers

This directory wraps the Go binary built by [../Dockerfile](../Dockerfile) with a thin Cloudflare Worker + Durable Object (`@cloudflare/containers`) so the service can run on Cloudflare Containers with zero changes to the Go HTTP/SSE server.

## Prerequisites

1. **Cloudflare Workers Paid plan** (required by Cloudflare Containers).
2. **Docker** running locally (Wrangler builds `../Dockerfile` for `linux/amd64` and pushes the image on `wrangler deploy`).
3. **Supabase** project with Postgres connection string:
   - Use **Supavisor Transaction Pooler** (port `6543`, `sslmode=require`) for `DATABASE_URL` so container scale-out does not exhaust Postgres connections.
   - Keep `CLOUD_AUTO_MIGRATE=false` in production and run migrations once during release (see below).

## 1. Install Wrangler & Dependencies

This directory is intentionally outside the root npm workspace so monorepo installs do not pull Cloudflare tooling:

```bash
cd services/cloud/cloudflare
npm install
```

## 2. Configure Non-Secret Vars

Edit `vars` in [`wrangler.jsonc`](./wrangler.jsonc) for your environment:

- `PUBLIC_BASE_URL`: Your custom domain / Worker URL (must be `https://` when `CLOUD_ENV=prod`).
- `SUPABASE_URL`: Your Supabase project URL.
- `ALLOWED_ORIGINS` & `ALLOWED_RETURN_PREFIXES`: Frontend origins allowed for CORS and OAuth `return_to`.
- `CLOUD_DB_MAX_CONNS`: Defaults to `4` per container instance (keep `CONTAINER_INSTANCES * CLOUD_DB_MAX_CONNS` well under your Supabase pooler limit).
- `CONTAINER_INSTANCES`: Start at `1` (single warm container); increase up to `max_instances` as traffic grows.

## 3. Configure Secrets

Never put secrets into `wrangler.jsonc`. Upload them via Wrangler:

```bash
npx wrangler secret put DATABASE_URL
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY
npx wrangler secret put SESSION_ENC_KEYS
npx wrangler secret put DEEPSEEK_API_KEY
```

Optional overrides:

```bash
npx wrangler secret put CLOUD_LLM_PRICING_JSON
```

## 4. Run Database Migrations

Before the first deployment (and whenever `services/cloud/internal/db/migrations/` changes), apply SQL migrations against the **direct** (or session-pooler) Supabase Postgres URL:

```bash
cd services/cloud
# Run once with CLOUD_AUTO_MIGRATE=true or apply SQL files from internal/db/migrations/
```

## 5. Deploy

Ensure Docker is running, then deploy:

```bash
cd services/cloud/cloudflare
npm run deploy
```

## 6. Logs & Observability

`services/cloud` emits single-line structured JSON logs via Go `log/slog` to `stdout`, automatically carrying `request_id` and `cf_ray` (from Cloudflare's `CF-Ray` header), plus `llm request settled` summaries with token usage, cost, duration, and TTFT (never logging prompt/completion bodies, cookies, or tokens).

- **Live tail**: `npm run tail`
- **Dashboard (7-day retention)**: Cloudflare Dashboard → **Workers & Pages → Observability → Logs** → filter the `Containers` dataset by `request_id`, `cf_ray`, `user_id`, `level`, or `msg`.
- **Long-term retention / alerting**: Enable **Cloudflare Logpush** to R2 (archive) or Axiom / Better Stack / Grafana Cloud / Datadog, and alert on `level=ERROR`, `msg="credit settlement failed"`, or `msg="llm request settled with uncollected shortfall"`.
- **Adjusting verbosity**: Set `LOG_LEVEL` (`debug` | `info` | `warn` | `error`) in `wrangler.jsonc` and redeploy.

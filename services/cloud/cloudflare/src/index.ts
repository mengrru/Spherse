import { Container, getRandom } from "@cloudflare/containers";

export interface Env {
  SPHERSE_CLOUD_CONTAINER: DurableObjectNamespace<SpherseCloudContainer>;
  CLOUD_ENV: string;
  PORT?: string;
  LOG_LEVEL?: string;
  CLOUD_AUTO_MIGRATE?: string;
  CLOUD_DB_MAX_CONNS?: string;
  CONTAINER_INSTANCES?: string;
  PUBLIC_BASE_URL: string;
  SUPABASE_URL: string;
  SUPABASE_PUBLISHABLE_KEY: string;
  DATABASE_URL: string;
  MIGRATION_DATABASE_URL?: string;
  SESSION_ENC_KEYS: string;
  ALLOWED_ORIGINS: string;
  ALLOWED_RETURN_PREFIXES: string;
  TRUSTED_PROXY_CIDRS?: string;
  INSECURE_LOCAL_DEV?: string;
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_BASE_URL?: string;
  CLOUD_INITIAL_CREDITS_MICRO?: string;
  CLOUD_MAX_CONCURRENT_LLM_STREAMS?: string;
  CLOUD_LLM_PRICING_JSON?: string;
  BLOB_S3_ENDPOINT?: string;
  BLOB_S3_REGION?: string;
  BLOB_S3_BUCKET?: string;
  BLOB_S3_ACCESS_KEY_ID?: string;
  BLOB_S3_SECRET_ACCESS_KEY?: string;
  BLOB_S3_FORCE_PATH_STYLE?: string;
  CLOUD_SYNC_MAX_FILE_BYTES?: string;
  CLOUD_SYNC_MAX_SPACE_BYTES?: string;
  CLOUD_SYNC_MAX_USER_BYTES?: string;
  CLOUD_SYNC_MAX_SPACES_PER_USER?: string;
}

const FORWARDED_ENV_KEYS = [
  "CLOUD_ENV",
  "PORT",
  "LOG_LEVEL",
  "CLOUD_AUTO_MIGRATE",
  "CLOUD_DB_MAX_CONNS",
  "PUBLIC_BASE_URL",
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "DATABASE_URL",
  "MIGRATION_DATABASE_URL",
  "SESSION_ENC_KEYS",
  "ALLOWED_ORIGINS",
  "ALLOWED_RETURN_PREFIXES",
  "TRUSTED_PROXY_CIDRS",
  "INSECURE_LOCAL_DEV",
  "DEEPSEEK_API_KEY",
  "DEEPSEEK_BASE_URL",
  "CLOUD_INITIAL_CREDITS_MICRO",
  "CLOUD_MAX_CONCURRENT_LLM_STREAMS",
  "CLOUD_LLM_PRICING_JSON",
  "BLOB_S3_ENDPOINT",
  "BLOB_S3_REGION",
  "BLOB_S3_BUCKET",
  "BLOB_S3_ACCESS_KEY_ID",
  "BLOB_S3_SECRET_ACCESS_KEY",
  "BLOB_S3_FORCE_PATH_STYLE",
  "CLOUD_SYNC_MAX_FILE_BYTES",
  "CLOUD_SYNC_MAX_SPACE_BYTES",
  "CLOUD_SYNC_MAX_USER_BYTES",
  "CLOUD_SYNC_MAX_SPACES_PER_USER",
] as const;

function buildContainerEnv(env: Env): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of FORWARDED_ENV_KEYS) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) {
      result[key] = value;
    }
  }
  return result;
}

function parseInstanceCount(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "1", 10);
  if (!Number.isFinite(parsed) || parsed <= 1) {
    return 1;
  }
  return Math.min(parsed, 10);
}

export class SpherseCloudContainer extends Container<Env> {
  defaultPort = 8787;
  sleepAfter = "10m";
  enableInternet = true;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.envVars = buildContainerEnv(env);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const instances = parseInstanceCount(env.CONTAINER_INSTANCES);
    const stub =
      instances === 1
        ? env.SPHERSE_CLOUD_CONTAINER.getByName("primary")
        : await getRandom(env.SPHERSE_CLOUD_CONTAINER, instances);
    return stub.fetch(request);
  },
};

CREATE SCHEMA IF NOT EXISTS cloud;

REVOKE ALL ON SCHEMA cloud FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA cloud FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA cloud FROM authenticated';
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS cloud.sessions (
  id                 BYTEA PRIMARY KEY,
  user_id            UUID NOT NULL,
  email              TEXT,
  display_name       TEXT,
  avatar_url         TEXT,
  provider           TEXT NOT NULL,
  access_token_enc   BYTEA NOT NULL,
  refresh_token_enc  BYTEA NOT NULL,
  access_expires_at  TIMESTAMPTZ NOT NULL,
  session_expires_at TIMESTAMPTZ NOT NULL,
  refreshing_until   TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cloud_sessions_user_id
  ON cloud.sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_cloud_sessions_expires_at
  ON cloud.sessions (session_expires_at);

REVOKE ALL ON ALL TABLES IN SCHEMA cloud FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA cloud FROM anon';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA cloud REVOKE ALL ON TABLES FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA cloud FROM authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA cloud REVOKE ALL ON TABLES FROM authenticated';
  END IF;
END
$$;

ALTER TABLE cloud.sessions ENABLE ROW LEVEL SECURITY;

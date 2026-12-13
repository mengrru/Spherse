CREATE TABLE IF NOT EXISTS cloud.credit_accounts (
  user_id        UUID PRIMARY KEY,
  balance_micro  BIGINT NOT NULL CHECK (balance_micro >= 0),
  reserved_micro BIGINT NOT NULL DEFAULT 0 CHECK (reserved_micro >= 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cloud.credit_reservations (
  id             UUID PRIMARY KEY,
  user_id        UUID NOT NULL REFERENCES cloud.credit_accounts(user_id),
  provider       TEXT NOT NULL,
  model_id       TEXT NOT NULL,
  reserved_micro BIGINT NOT NULL CHECK (reserved_micro >= 0),
  status         TEXT NOT NULL CHECK (status IN ('held', 'settled', 'released', 'expired')),
  expires_at     TIMESTAMPTZ NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_cloud_credit_reservations_user_held
  ON cloud.credit_reservations (user_id)
  WHERE status = 'held';

CREATE INDEX IF NOT EXISTS idx_cloud_credit_reservations_expires_held
  ON cloud.credit_reservations (expires_at)
  WHERE status = 'held';

CREATE TABLE IF NOT EXISTS cloud.credit_ledger (
  id                  BIGSERIAL PRIMARY KEY,
  user_id             UUID NOT NULL REFERENCES cloud.credit_accounts(user_id),
  entry_type          TEXT NOT NULL CHECK (entry_type IN ('signup_grant', 'usage_debit', 'adjustment')),
  delta_micro         BIGINT NOT NULL,
  balance_after_micro BIGINT NOT NULL CHECK (balance_after_micro >= 0),
  reference_id        TEXT NOT NULL,
  provider            TEXT,
  model_id            TEXT,
  prompt_tokens       INTEGER,
  cache_hit_tokens    INTEGER,
  cache_miss_tokens   INTEGER,
  completion_tokens   INTEGER,
  metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_cloud_credit_ledger_type_ref UNIQUE (entry_type, reference_id)
);

CREATE INDEX IF NOT EXISTS idx_cloud_credit_ledger_user_created
  ON cloud.credit_ledger (user_id, created_at DESC);

REVOKE ALL ON TABLE cloud.credit_accounts, cloud.credit_reservations, cloud.credit_ledger FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cloud FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE cloud.credit_accounts, cloud.credit_reservations, cloud.credit_ledger FROM anon';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA cloud FROM anon';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA cloud REVOKE ALL ON SEQUENCES FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE cloud.credit_accounts, cloud.credit_reservations, cloud.credit_ledger FROM authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA cloud FROM authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA cloud REVOKE ALL ON SEQUENCES FROM authenticated';
  END IF;
END
$$;

ALTER TABLE cloud.credit_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.credit_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.credit_ledger ENABLE ROW LEVEL SECURITY;

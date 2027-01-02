CREATE TABLE IF NOT EXISTS cloud.spaces (
  id                       UUID PRIMARY KEY,
  name                     TEXT NOT NULL,
  billing_owner_id         UUID NOT NULL,
  head_revision            BIGINT NOT NULL DEFAULT 0 CHECK (head_revision >= 0),
  min_incremental_revision BIGINT NOT NULL DEFAULT 0 CHECK (min_incremental_revision >= 0),
  storage_bytes            BIGINT NOT NULL DEFAULT 0 CHECK (storage_bytes >= 0),
  active_file_count        INTEGER NOT NULL DEFAULT 0 CHECK (active_file_count >= 0),
  created_by               UUID NOT NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at               TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_cloud_spaces_billing_owner_active
  ON cloud.spaces (billing_owner_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_cloud_spaces_deleted_at
  ON cloud.spaces (deleted_at)
  WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS cloud.space_members (
  space_id   UUID NOT NULL REFERENCES cloud.spaces(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_cloud_space_members_user
  ON cloud.space_members (user_id, space_id);

CREATE TABLE IF NOT EXISTS cloud.blobs (
  space_id        UUID NOT NULL REFERENCES cloud.spaces(id) ON DELETE CASCADE,
  sha256          TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes      BIGINT NOT NULL CHECK (size_bytes > 0),
  storage_key     TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('pending', 'ready')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  unreferenced_at TIMESTAMPTZ,
  PRIMARY KEY (space_id, sha256)
);

CREATE INDEX IF NOT EXISTS idx_cloud_blobs_pending_gc
  ON cloud.blobs (created_at)
  WHERE state = 'pending';

CREATE INDEX IF NOT EXISTS idx_cloud_blobs_unreferenced_gc
  ON cloud.blobs (unreferenced_at)
  WHERE unreferenced_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS cloud.blob_gc_queue (
  id          BIGSERIAL PRIMARY KEY,
  storage_key TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cloud.space_files (
  space_id    UUID NOT NULL REFERENCES cloud.spaces(id) ON DELETE CASCADE,
  path        TEXT NOT NULL,
  deleted     BOOLEAN NOT NULL DEFAULT FALSE,
  blob_sha256 TEXT,
  size_bytes  BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  revision    BIGINT NOT NULL CHECK (revision > 0),
  updated_by  UUID NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, path),
  CHECK (
    (deleted = TRUE AND blob_sha256 IS NULL AND size_bytes = 0) OR
    (deleted = FALSE AND size_bytes = 0 AND blob_sha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855') OR
    (deleted = FALSE AND size_bytes > 0 AND blob_sha256 ~ '^[0-9a-f]{64}$' AND blob_sha256 <> 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  )
);

CREATE INDEX IF NOT EXISTS idx_cloud_space_files_revision
  ON cloud.space_files (space_id, revision, path);

CREATE INDEX IF NOT EXISTS idx_cloud_space_files_live_blob
  ON cloud.space_files (space_id, blob_sha256)
  WHERE deleted = FALSE AND size_bytes > 0;

CREATE UNIQUE INDEX IF NOT EXISTS uq_cloud_space_files_live_lower_path
  ON cloud.space_files (space_id, lower(path))
  WHERE deleted = FALSE;

CREATE INDEX IF NOT EXISTS idx_cloud_space_files_live_lower_pattern
  ON cloud.space_files (space_id, lower(path) text_pattern_ops)
  WHERE deleted = FALSE;

CREATE TABLE IF NOT EXISTS cloud.space_revisions (
  space_id        UUID NOT NULL REFERENCES cloud.spaces(id) ON DELETE CASCADE,
  revision        BIGINT NOT NULL CHECK (revision > 0),
  author_user_id  UUID NOT NULL,
  device_id       TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash    TEXT NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  ops_count       INTEGER NOT NULL CHECK (ops_count >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, revision),
  CONSTRAINT uq_cloud_space_revisions_idempotency UNIQUE (space_id, author_user_id, idempotency_key)
);

REVOKE ALL ON TABLE
  cloud.spaces,
  cloud.space_members,
  cloud.blobs,
  cloud.blob_gc_queue,
  cloud.space_files,
  cloud.space_revisions
FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA cloud FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE cloud.spaces, cloud.space_members, cloud.blobs, cloud.blob_gc_queue, cloud.space_files, cloud.space_revisions FROM anon';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA cloud FROM anon';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA cloud REVOKE ALL ON SEQUENCES FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE cloud.spaces, cloud.space_members, cloud.blobs, cloud.blob_gc_queue, cloud.space_files, cloud.space_revisions FROM authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA cloud FROM authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA cloud REVOKE ALL ON SEQUENCES FROM authenticated';
  END IF;
END
$$;

ALTER TABLE cloud.spaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.space_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.blob_gc_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.space_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE cloud.space_revisions ENABLE ROW LEVEL SECURITY;

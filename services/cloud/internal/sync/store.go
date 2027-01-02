package sync

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type PreparedUpload struct {
	SHA256     string
	SizeBytes  int64
	Status     string
	StorageKey string
}

type CommitStoreInput struct {
	SpaceID         string
	UserID          string
	BaseRevision    int64
	IdempotencyKey  string
	RequestHash     string
	DeviceID        string
	SpaceName       *string
	Ops             []CommitOp
	VerifiedPending map[string]string
	Quota           QuotaConfig
}

type IdempotencyMatch struct {
	Revision     int64
	HeadRevision int64
	StorageBytes int64
	RequestHash  string
}

type Store interface {
	ListSpaces(ctx context.Context, userID string, quota QuotaConfig) (ListSpacesResult, error)
	CreateSpace(ctx context.Context, userID, spaceID, name string, quota QuotaConfig) (SpaceSummary, error)
	GetSpace(ctx context.Context, userID, spaceID string, quota QuotaConfig) (GetSpaceResult, error)
	SoftDeleteSpace(ctx context.Context, userID, spaceID string) error
	GetSpaceAccess(ctx context.Context, userID, spaceID string) (SpaceAccess, error)
	GetChanges(ctx context.Context, userID, spaceID string, since int64, limit int, cursor string) (ChangesResult, error)
	PreparePresignUploads(ctx context.Context, userID, spaceID string, items []PresignUploadItem, newKeyFn func(sha256Hex string) (string, error), quota QuotaConfig) ([]PreparedUpload, error)
	GetBlobsBySHA(ctx context.Context, spaceID string, sha256s []string) (map[string]BlobRecord, error)
	FindCommitByIdempotencyKey(ctx context.Context, spaceID, userID, idempotencyKey string) (IdempotencyMatch, bool, error)
	Commit(ctx context.Context, in CommitStoreInput) (CommitResult, error)
	SweepExpiredForGC(ctx context.Context, pendingBefore, unreferencedBefore, deletedSpaceBefore time.Time, batchSize int) (int, error)
	ListGCQueue(ctx context.Context, limit int) ([]GCQueueItem, error)
	DeleteGCQueueItem(ctx context.Context, id int64) error
}

type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore {
	return &PostgresStore{pool: pool}
}

func (s *PostgresStore) ListSpaces(ctx context.Context, userID string, quota QuotaConfig) (ListSpacesResult, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return ListSpacesResult{}, fmt.Errorf("begin list spaces tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	rows, err := tx.Query(ctx, `
		SELECT s.id::text, s.name, m.role, s.head_revision, s.storage_bytes, s.active_file_count, s.created_at, s.updated_at
		FROM cloud.space_members m
		JOIN cloud.spaces s ON s.id = m.space_id
		WHERE m.user_id = $1 AND s.deleted_at IS NULL
		ORDER BY s.updated_at DESC, s.id ASC
	`, userID)
	if err != nil {
		return ListSpacesResult{}, fmt.Errorf("query spaces: %w", err)
	}
	spaces := make([]SpaceSummary, 0)
	for rows.Next() {
		var sp SpaceSummary
		if err := rows.Scan(&sp.ID, &sp.Name, &sp.Role, &sp.HeadRevision, &sp.StorageBytes, &sp.ActiveFileCount, &sp.CreatedAt, &sp.UpdatedAt); err != nil {
			rows.Close()
			return ListSpacesResult{}, fmt.Errorf("scan space: %w", err)
		}
		spaces = append(spaces, sp)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return ListSpacesResult{}, fmt.Errorf("iterate spaces: %w", err)
	}
	rows.Close()

	usedBytes, spaceCount, err := queryOwnerUsage(ctx, tx, userID)
	if err != nil {
		return ListSpacesResult{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return ListSpacesResult{}, fmt.Errorf("commit list spaces tx: %w", err)
	}
	return ListSpacesResult{
		Spaces: spaces,
		Quota: SyncQuota{
			UsedBytes:        usedBytes,
			MaxUserBytes:     quota.MaxUserBytes,
			MaxSpaceBytes:    quota.MaxSpaceBytes,
			MaxFileBytes:     quota.MaxFileBytes,
			SpaceCount:       spaceCount,
			MaxSpacesPerUser: quota.MaxSpacesPerUser,
		},
	}, nil
}

func (s *PostgresStore) CreateSpace(ctx context.Context, userID, spaceID, name string, quota QuotaConfig) (SpaceSummary, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return SpaceSummary{}, fmt.Errorf("begin create space tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if err := lockBillingOwner(ctx, tx, userID); err != nil {
		return SpaceSummary{}, err
	}

	_, spaceCount, err := queryOwnerUsage(ctx, tx, userID)
	if err != nil {
		return SpaceSummary{}, err
	}
	if spaceCount >= quota.MaxSpacesPerUser {
		return SpaceSummary{}, ErrSpaceLimitExceeded
	}

	var sp SpaceSummary
	sp.Role = RoleOwner
	err = tx.QueryRow(ctx, `
		INSERT INTO cloud.spaces (id, name, billing_owner_id, created_by)
		VALUES ($1, $2, $3, $3)
		RETURNING id::text, name, head_revision, storage_bytes, active_file_count, created_at, updated_at
	`, spaceID, name, userID).Scan(
		&sp.ID, &sp.Name, &sp.HeadRevision, &sp.StorageBytes, &sp.ActiveFileCount, &sp.CreatedAt, &sp.UpdatedAt,
	)
	if err != nil {
		return SpaceSummary{}, fmt.Errorf("insert space: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO cloud.space_members (space_id, user_id, role)
		VALUES ($1, $2, $3)
	`, spaceID, userID, RoleOwner); err != nil {
		return SpaceSummary{}, fmt.Errorf("insert space member: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return SpaceSummary{}, fmt.Errorf("commit create space tx: %w", err)
	}
	return sp, nil
}

func (s *PostgresStore) GetSpace(ctx context.Context, userID, spaceID string, quota QuotaConfig) (GetSpaceResult, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return GetSpaceResult{}, fmt.Errorf("begin get space tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var sp SpaceSummary
	var billingOwnerID string
	err = tx.QueryRow(ctx, `
		SELECT s.id::text, s.name, s.billing_owner_id::text, m.role, s.head_revision, s.storage_bytes, s.active_file_count, s.created_at, s.updated_at
		FROM cloud.space_members m
		JOIN cloud.spaces s ON s.id = m.space_id
		WHERE m.space_id = $1 AND m.user_id = $2 AND s.deleted_at IS NULL
	`, spaceID, userID).Scan(
		&sp.ID, &sp.Name, &billingOwnerID, &sp.Role, &sp.HeadRevision, &sp.StorageBytes, &sp.ActiveFileCount, &sp.CreatedAt, &sp.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return GetSpaceResult{}, ErrSpaceNotFound
	}
	if err != nil {
		return GetSpaceResult{}, fmt.Errorf("query space: %w", err)
	}

	usedBytes, spaceCount, err := queryOwnerUsage(ctx, tx, billingOwnerID)
	if err != nil {
		return GetSpaceResult{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return GetSpaceResult{}, fmt.Errorf("commit get space tx: %w", err)
	}
	return GetSpaceResult{
		Space: sp,
		Quota: SyncQuota{
			UsedBytes:        usedBytes,
			MaxUserBytes:     quota.MaxUserBytes,
			MaxSpaceBytes:    quota.MaxSpaceBytes,
			MaxFileBytes:     quota.MaxFileBytes,
			SpaceCount:       spaceCount,
			MaxSpacesPerUser: quota.MaxSpacesPerUser,
		},
	}, nil
}

func (s *PostgresStore) SoftDeleteSpace(ctx context.Context, userID, spaceID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin delete space tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var role string
	err = tx.QueryRow(ctx, `
		SELECT m.role
		FROM cloud.space_members m
		JOIN cloud.spaces s ON s.id = m.space_id
		WHERE m.space_id = $1 AND m.user_id = $2 AND s.deleted_at IS NULL
		FOR UPDATE OF s
	`, spaceID, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSpaceNotFound
	}
	if err != nil {
		return fmt.Errorf("check delete space access: %w", err)
	}
	if role != RoleOwner {
		return ErrForbidden
	}

	if _, err := tx.Exec(ctx, `
		UPDATE cloud.spaces
		SET deleted_at = now(), updated_at = now()
		WHERE id = $1 AND deleted_at IS NULL
	`, spaceID); err != nil {
		return fmt.Errorf("soft delete space: %w", err)
	}
	return tx.Commit(ctx)
}

func (s *PostgresStore) GetSpaceAccess(ctx context.Context, userID, spaceID string) (SpaceAccess, error) {
	var access SpaceAccess
	access.SpaceID = spaceID
	err := s.pool.QueryRow(ctx, `
		SELECT s.billing_owner_id::text, m.role
		FROM cloud.space_members m
		JOIN cloud.spaces s ON s.id = m.space_id
		WHERE m.space_id = $1 AND m.user_id = $2 AND s.deleted_at IS NULL
	`, spaceID, userID).Scan(&access.BillingOwnerID, &access.Role)
	if errors.Is(err, pgx.ErrNoRows) {
		return SpaceAccess{}, ErrSpaceNotFound
	}
	if err != nil {
		return SpaceAccess{}, fmt.Errorf("query space access: %w", err)
	}
	return access, nil
}

type changesCursor struct {
	Rev  int64  `json:"r"`
	Path string `json:"p"`
}

func encodeChangesCursor(rev int64, path string) string {
	b, _ := json.Marshal(changesCursor{Rev: rev, Path: path})
	return base64.RawURLEncoding.EncodeToString(b)
}

func decodeChangesCursor(raw string) (changesCursor, error) {
	if len(raw) > 2048 {
		return changesCursor{}, fmt.Errorf("%w: cursor too long", ErrInvalidArgument)
	}
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return changesCursor{}, fmt.Errorf("%w: invalid cursor encoding", ErrInvalidArgument)
	}
	var c changesCursor
	if err := json.Unmarshal(b, &c); err != nil || c.Rev <= 0 || c.Path == "" {
		return changesCursor{}, fmt.Errorf("%w: invalid cursor payload", ErrInvalidArgument)
	}
	return c, nil
}

func (s *PostgresStore) GetChanges(ctx context.Context, userID, spaceID string, since int64, limit int, cursor string) (ChangesResult, error) {
	if since < 0 {
		return ChangesResult{}, fmt.Errorf("%w: since must be non-negative", ErrInvalidArgument)
	}
	if limit <= 0 {
		limit = DefaultChangesLimit
	}
	if limit > MaxChangesLimit {
		limit = MaxChangesLimit
	}

	var cur changesCursor
	hasCursor := strings.TrimSpace(cursor) != ""
	if hasCursor {
		parsed, err := decodeChangesCursor(strings.TrimSpace(cursor))
		if err != nil {
			return ChangesResult{}, err
		}
		cur = parsed
	}

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return ChangesResult{}, fmt.Errorf("begin changes tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var role string
	var headRev, minIncRev int64
	err = tx.QueryRow(ctx, `
		SELECT m.role, s.head_revision, s.min_incremental_revision
		FROM cloud.space_members m
		JOIN cloud.spaces s ON s.id = m.space_id
		WHERE m.space_id = $1 AND m.user_id = $2 AND s.deleted_at IS NULL
	`, spaceID, userID).Scan(&role, &headRev, &minIncRev)
	if errors.Is(err, pgx.ErrNoRows) {
		return ChangesResult{}, ErrSpaceNotFound
	}
	if err != nil {
		return ChangesResult{}, fmt.Errorf("query changes header: %w", err)
	}
	if !CanRead(role) {
		return ChangesResult{}, ErrForbidden
	}

	resetRequired := since < minIncRev
	effectiveSince := since
	if resetRequired {
		effectiveSince = 0
	}

	var rows pgx.Rows
	if resetRequired {
		if hasCursor {
			rows, err = tx.Query(ctx, `
				SELECT path, deleted, blob_sha256, size_bytes, revision, updated_by::text, updated_at
				FROM cloud.space_files
				WHERE space_id = $1 AND deleted = FALSE AND revision <= $2 AND (revision, path) > ($3, $4)
				ORDER BY revision ASC, path ASC
				LIMIT $5
			`, spaceID, headRev, cur.Rev, cur.Path, limit+1)
		} else {
			rows, err = tx.Query(ctx, `
				SELECT path, deleted, blob_sha256, size_bytes, revision, updated_by::text, updated_at
				FROM cloud.space_files
				WHERE space_id = $1 AND deleted = FALSE AND revision <= $2
				ORDER BY revision ASC, path ASC
				LIMIT $3
			`, spaceID, headRev, limit+1)
		}
	} else {
		if hasCursor {
			rows, err = tx.Query(ctx, `
				SELECT path, deleted, blob_sha256, size_bytes, revision, updated_by::text, updated_at
				FROM cloud.space_files
				WHERE space_id = $1 AND revision > $2 AND revision <= $3 AND (revision, path) > ($4, $5)
				ORDER BY revision ASC, path ASC
				LIMIT $6
			`, spaceID, effectiveSince, headRev, cur.Rev, cur.Path, limit+1)
		} else {
			rows, err = tx.Query(ctx, `
				SELECT path, deleted, blob_sha256, size_bytes, revision, updated_by::text, updated_at
				FROM cloud.space_files
				WHERE space_id = $1 AND revision > $2 AND revision <= $3
				ORDER BY revision ASC, path ASC
				LIMIT $4
			`, spaceID, effectiveSince, headRev, limit+1)
		}
	}
	if err != nil {
		return ChangesResult{}, fmt.Errorf("query changes rows: %w", err)
	}
	entries := make([]FileEntry, 0, min(limit, 64))
	for rows.Next() {
		var e FileEntry
		if err := rows.Scan(&e.Path, &e.Deleted, &e.SHA256, &e.SizeBytes, &e.Revision, &e.UpdatedBy, &e.UpdatedAt); err != nil {
			rows.Close()
			return ChangesResult{}, fmt.Errorf("scan change row: %w", err)
		}
		entries = append(entries, e)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return ChangesResult{}, fmt.Errorf("iterate change rows: %w", err)
	}
	rows.Close()

	if err := tx.Commit(ctx); err != nil {
		return ChangesResult{}, fmt.Errorf("commit changes tx: %w", err)
	}

	hasMore := false
	var nextCursor *string
	if len(entries) > limit {
		hasMore = true
		entries = entries[:limit]
		last := entries[len(entries)-1]
		encoded := encodeChangesCursor(last.Revision, last.Path)
		nextCursor = &encoded
	}

	return ChangesResult{
		HeadRevision:  headRev,
		Role:          role,
		ResetRequired: resetRequired,
		Entries:       entries,
		HasMore:       hasMore,
		NextCursor:    nextCursor,
	}, nil
}

func (s *PostgresStore) PreparePresignUploads(
	ctx context.Context,
	userID, spaceID string,
	items []PresignUploadItem,
	newKeyFn func(sha256Hex string) (string, error),
	quota QuotaConfig,
) ([]PreparedUpload, error) {
	access, err := s.GetSpaceAccess(ctx, userID, spaceID)
	if err != nil {
		return nil, err
	}
	if !CanWrite(access.Role) {
		return nil, ErrForbidden
	}

	dedup := make(map[string]int64, len(items))
	orderedSHAs := make([]string, 0, len(items))
	for _, it := range items {
		if prev, ok := dedup[it.SHA256]; ok {
			if prev != it.SizeBytes {
				return nil, ErrBlobSizeMismatch
			}
			continue
		}
		dedup[it.SHA256] = it.SizeBytes
		orderedSHAs = append(orderedSHAs, it.SHA256)
	}
	sort.Strings(orderedSHAs)

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("begin presign upload tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if err := lockBillingOwner(ctx, tx, access.BillingOwnerID); err != nil {
		return nil, err
	}

	var role string
	var spaceStorageBytes int64
	err = tx.QueryRow(ctx, `
		SELECT m.role, s.storage_bytes
		FROM cloud.space_members m
		JOIN cloud.spaces s ON s.id = m.space_id
		WHERE m.space_id = $1 AND m.user_id = $2 AND s.deleted_at IS NULL
		FOR UPDATE OF s
	`, spaceID, userID).Scan(&role, &spaceStorageBytes)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrSpaceNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("lock space for presign: %w", err)
	}
	if !CanWrite(role) {
		return nil, ErrForbidden
	}

	ownerUsedBytes, _, err := queryOwnerUsage(ctx, tx, access.BillingOwnerID)
	if err != nil {
		return nil, err
	}

	var pendingBytes int64
	var pendingCount int
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(size_bytes), 0), COUNT(*)
		FROM cloud.blobs
		WHERE space_id = $1 AND state = 'pending'
	`, spaceID).Scan(&pendingBytes, &pendingCount); err != nil {
		return nil, fmt.Errorf("query space pending blobs: %w", err)
	}

	var ownerPendingBytes int64
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(b.size_bytes), 0)
		FROM cloud.blobs b
		JOIN cloud.spaces s ON s.id = b.space_id
		WHERE s.billing_owner_id = $1 AND s.deleted_at IS NULL AND b.state = 'pending'
	`, access.BillingOwnerID).Scan(&ownerPendingBytes); err != nil {
		return nil, fmt.Errorf("query owner pending blobs: %w", err)
	}

	bySHA := make(map[string]PreparedUpload, len(orderedSHAs))
	for _, sha := range orderedSHAs {
		sizeBytes := dedup[sha]
		if sizeBytes > quota.MaxFileBytes {
			return nil, ErrFileTooLarge
		}

		var existingSize int64
		var existingKey, existingState string
		err := tx.QueryRow(ctx, `
			SELECT size_bytes, storage_key, state
			FROM cloud.blobs
			WHERE space_id = $1 AND sha256 = $2
			FOR UPDATE
		`, spaceID, sha).Scan(&existingSize, &existingKey, &existingState)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, fmt.Errorf("query blob %s: %w", sha, err)
		}

		if err == nil && existingState == BlobStateReady {
			if existingSize != sizeBytes {
				return nil, ErrBlobSizeMismatch
			}
			bySHA[sha] = PreparedUpload{
				SHA256:     sha,
				SizeBytes:  sizeBytes,
				Status:     "exists",
				StorageKey: existingKey,
			}
			continue
		}

		newKey, keyErr := newKeyFn(sha)
		if keyErr != nil {
			return nil, fmt.Errorf("generate blob storage key: %w", keyErr)
		}

		if err == nil && existingState == BlobStatePending {
			sizeDelta := sizeBytes - existingSize
			if sizeDelta > 0 {
				if pendingBytes+sizeDelta > quota.MaxPendingBytesPerSpc {
					return nil, ErrPendingQuotaExceeded
				}
				if spaceStorageBytes+pendingBytes+sizeDelta > quota.MaxSpaceBytes {
					return nil, ErrQuotaExceeded
				}
				if ownerUsedBytes+ownerPendingBytes+sizeDelta > quota.MaxUserBytes {
					return nil, ErrQuotaExceeded
				}
			}
			if _, err := tx.Exec(ctx, `INSERT INTO cloud.blob_gc_queue (storage_key) VALUES ($1)`, existingKey); err != nil {
				return nil, fmt.Errorf("enqueue replaced pending blob: %w", err)
			}
			if _, err := tx.Exec(ctx, `
				UPDATE cloud.blobs
				SET size_bytes = $3, storage_key = $4, created_at = now(), unreferenced_at = NULL
				WHERE space_id = $1 AND sha256 = $2
			`, spaceID, sha, sizeBytes, newKey); err != nil {
				return nil, fmt.Errorf("update pending blob: %w", err)
			}
			pendingBytes += sizeDelta
			ownerPendingBytes += sizeDelta
		} else {
			if pendingCount+1 > quota.MaxPendingBlobsPerSpc || pendingBytes+sizeBytes > quota.MaxPendingBytesPerSpc {
				return nil, ErrPendingQuotaExceeded
			}
			if spaceStorageBytes+pendingBytes+sizeBytes > quota.MaxSpaceBytes {
				return nil, ErrQuotaExceeded
			}
			if ownerUsedBytes+ownerPendingBytes+sizeBytes > quota.MaxUserBytes {
				return nil, ErrQuotaExceeded
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO cloud.blobs (space_id, sha256, size_bytes, storage_key, state)
				VALUES ($1, $2, $3, $4, 'pending')
			`, spaceID, sha, sizeBytes, newKey); err != nil {
				return nil, fmt.Errorf("insert pending blob: %w", err)
			}
			pendingCount++
			pendingBytes += sizeBytes
			ownerPendingBytes += sizeBytes
		}

		bySHA[sha] = PreparedUpload{
			SHA256:     sha,
			SizeBytes:  sizeBytes,
			Status:     "upload",
			StorageKey: newKey,
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("commit presign upload tx: %w", err)
	}

	out := make([]PreparedUpload, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for _, it := range items {
		if _, dup := seen[it.SHA256]; dup {
			continue
		}
		seen[it.SHA256] = struct{}{}
		out = append(out, bySHA[it.SHA256])
	}
	return out, nil
}

func (s *PostgresStore) GetBlobsBySHA(ctx context.Context, spaceID string, sha256s []string) (map[string]BlobRecord, error) {
	result := make(map[string]BlobRecord, len(sha256s))
	if len(sha256s) == 0 {
		return result, nil
	}
	rows, err := s.pool.Query(ctx, `
		SELECT space_id::text, sha256, size_bytes, storage_key, state, created_at, unreferenced_at
		FROM cloud.blobs
		WHERE space_id = $1 AND sha256 = ANY($2)
	`, spaceID, sha256s)
	if err != nil {
		return nil, fmt.Errorf("query blobs by sha: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var rec BlobRecord
		if err := rows.Scan(&rec.SpaceID, &rec.SHA256, &rec.SizeBytes, &rec.StorageKey, &rec.State, &rec.CreatedAt, &rec.UnreferencedAt); err != nil {
			return nil, fmt.Errorf("scan blob: %w", err)
		}
		result[rec.SHA256] = rec
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate blobs: %w", err)
	}
	return result, nil
}

func (s *PostgresStore) FindCommitByIdempotencyKey(ctx context.Context, spaceID, userID, idempotencyKey string) (IdempotencyMatch, bool, error) {
	var m IdempotencyMatch
	err := s.pool.QueryRow(ctx, `
		SELECT r.revision, s.head_revision, s.storage_bytes, r.request_hash
		FROM cloud.space_revisions r
		JOIN cloud.spaces s ON s.id = r.space_id
		WHERE r.space_id = $1 AND r.author_user_id = $2 AND r.idempotency_key = $3 AND s.deleted_at IS NULL
	`, spaceID, userID, idempotencyKey).Scan(&m.Revision, &m.HeadRevision, &m.StorageBytes, &m.RequestHash)
	if errors.Is(err, pgx.ErrNoRows) {
		return IdempotencyMatch{}, false, nil
	}
	if err != nil {
		return IdempotencyMatch{}, false, fmt.Errorf("lookup idempotency key: %w", err)
	}
	return m, true, nil
}

func (s *PostgresStore) Commit(ctx context.Context, in CommitStoreInput) (CommitResult, error) {
	access, err := s.GetSpaceAccess(ctx, in.UserID, in.SpaceID)
	if err != nil {
		return CommitResult{}, err
	}
	if !CanWrite(access.Role) {
		return CommitResult{}, ErrForbidden
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return CommitResult{}, fmt.Errorf("begin commit tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if err := lockBillingOwner(ctx, tx, access.BillingOwnerID); err != nil {
		return CommitResult{}, err
	}

	var role string
	var headRev, spaceStorageBytes int64
	var activeFileCount int
	err = tx.QueryRow(ctx, `
		SELECT m.role, s.head_revision, s.storage_bytes, s.active_file_count
		FROM cloud.space_members m
		JOIN cloud.spaces s ON s.id = m.space_id
		WHERE m.space_id = $1 AND m.user_id = $2 AND s.deleted_at IS NULL
		FOR UPDATE OF s
	`, in.SpaceID, in.UserID).Scan(&role, &headRev, &spaceStorageBytes, &activeFileCount)
	if errors.Is(err, pgx.ErrNoRows) {
		return CommitResult{}, ErrSpaceNotFound
	}
	if err != nil {
		return CommitResult{}, fmt.Errorf("lock space for commit: %w", err)
	}
	if !CanWrite(role) {
		return CommitResult{}, ErrForbidden
	}

	var existingRev int64
	var existingReqHash string
	err = tx.QueryRow(ctx, `
		SELECT revision, request_hash
		FROM cloud.space_revisions
		WHERE space_id = $1 AND author_user_id = $2 AND idempotency_key = $3
	`, in.SpaceID, in.UserID, in.IdempotencyKey).Scan(&existingRev, &existingReqHash)
	if err == nil {
		if existingReqHash != in.RequestHash {
			return CommitResult{}, ErrIdempotencyConflict
		}
		if err := tx.Commit(ctx); err != nil {
			return CommitResult{}, fmt.Errorf("commit idempotent replay tx: %w", err)
		}
		return CommitResult{
			Revision:         existingRev,
			HeadRevision:     headRev,
			StorageBytes:     spaceStorageBytes,
			IdempotentReplay: true,
		}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return CommitResult{}, fmt.Errorf("check idempotency: %w", err)
	}

	if in.BaseRevision != headRev {
		return CommitResult{}, &RevisionConflictError{HeadRevision: headRev}
	}

	deletes := make([]CommitOp, 0)
	upserts := make([]CommitOp, 0)
	neededBlobs := make(map[string]int64)
	for _, op := range in.Ops {
		if op.Op == OpDelete {
			deletes = append(deletes, op)
		} else {
			upserts = append(upserts, op)
			if op.SizeBytes > 0 && op.SHA256 != nil {
				neededBlobs[*op.SHA256] = op.SizeBytes
			}
		}
	}
	sort.Slice(deletes, func(i, j int) bool { return deletes[i].Path < deletes[j].Path })
	sort.Slice(upserts, func(i, j int) bool { return upserts[i].Path < upserts[j].Path })

	sortedBlobSHAs := make([]string, 0, len(neededBlobs))
	for sha := range neededBlobs {
		sortedBlobSHAs = append(sortedBlobSHAs, sha)
	}
	sort.Strings(sortedBlobSHAs)

	for _, sha := range sortedBlobSHAs {
		var blobSize int64
		var blobState, blobKey string
		err := tx.QueryRow(ctx, `
			SELECT size_bytes, state, storage_key
			FROM cloud.blobs
			WHERE space_id = $1 AND sha256 = $2
			FOR UPDATE
		`, in.SpaceID, sha).Scan(&blobSize, &blobState, &blobKey)
		if errors.Is(err, pgx.ErrNoRows) {
			return CommitResult{}, ErrBlobNotUploaded
		}
		if err != nil {
			return CommitResult{}, fmt.Errorf("lock blob %s: %w", sha, err)
		}
		if blobSize != neededBlobs[sha] {
			return CommitResult{}, ErrBlobSizeMismatch
		}
		if blobState == BlobStatePending {
			verifiedKey, ok := in.VerifiedPending[sha]
			if !ok || verifiedKey != blobKey {
				return CommitResult{}, ErrBlobNotUploaded
			}
			if _, err := tx.Exec(ctx, `
				UPDATE cloud.blobs
				SET state = 'ready', unreferenced_at = NULL
				WHERE space_id = $1 AND sha256 = $2 AND storage_key = $3 AND state = 'pending'
			`, in.SpaceID, sha, blobKey); err != nil {
				return CommitResult{}, fmt.Errorf("promote pending blob %s: %w", sha, err)
			}
		} else {
			if _, err := tx.Exec(ctx, `
				UPDATE cloud.blobs SET unreferenced_at = NULL
				WHERE space_id = $1 AND sha256 = $2 AND unreferenced_at IS NOT NULL
			`, in.SpaceID, sha); err != nil {
				return CommitResult{}, fmt.Errorf("clear unreferenced_at for %s: %w", sha, err)
			}
		}
	}

	nextRev := headRev + 1
	var storageDelta int64
	activeDelta := 0
	oldSHAs := make(map[string]struct{})

	for _, op := range deletes {
		var deleted bool
		var oldSHA *string
		var oldSize int64
		err := tx.QueryRow(ctx, `
			SELECT deleted, blob_sha256, size_bytes
			FROM cloud.space_files
			WHERE space_id = $1 AND path = $2
			FOR UPDATE
		`, in.SpaceID, op.Path).Scan(&deleted, &oldSHA, &oldSize)
		if errors.Is(err, pgx.ErrNoRows) || deleted {
			continue
		}
		if err != nil {
			return CommitResult{}, fmt.Errorf("lock file for delete %q: %w", op.Path, err)
		}
		if _, err := tx.Exec(ctx, `
			UPDATE cloud.space_files
			SET deleted = TRUE, blob_sha256 = NULL, size_bytes = 0, revision = $3, updated_by = $4, updated_at = now()
			WHERE space_id = $1 AND path = $2
		`, in.SpaceID, op.Path, nextRev, in.UserID); err != nil {
			return CommitResult{}, fmt.Errorf("delete file %q: %w", op.Path, err)
		}
		storageDelta -= oldSize
		activeDelta--
		if oldSHA != nil && oldSize > 0 && *oldSHA != EmptyFileSHA256 {
			oldSHAs[*oldSHA] = struct{}{}
		}
	}

	for _, op := range upserts {
		var livePath string
		err := tx.QueryRow(ctx, `
			SELECT path
			FROM cloud.space_files
			WHERE space_id = $1 AND deleted = FALSE AND lower(path) = lower($2)
			FOR UPDATE
		`, in.SpaceID, op.Path).Scan(&livePath)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return CommitResult{}, fmt.Errorf("check case collision %q: %w", op.Path, err)
		}
		if err == nil && livePath != op.Path {
			return CommitResult{}, ErrPathCaseConflict
		}

		ancestors := PathAncestors(op.Path)
		if len(ancestors) > 0 {
			var clash int
			err := tx.QueryRow(ctx, `
				SELECT 1
				FROM cloud.space_files
				WHERE space_id = $1 AND deleted = FALSE AND lower(path) IN (SELECT lower(a) FROM unnest($2::text[]) AS a)
				LIMIT 1
			`, in.SpaceID, ancestors).Scan(&clash)
			if err == nil {
				return CommitResult{}, ErrPathPrefixConflict
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return CommitResult{}, fmt.Errorf("check ancestor collision %q: %w", op.Path, err)
			}
		}

		descPattern := escapeLike(op.Path) + "/%"
		var descClash int
		err = tx.QueryRow(ctx, `
			SELECT 1
			FROM cloud.space_files
			WHERE space_id = $1 AND deleted = FALSE AND lower(path) LIKE lower($2) ESCAPE '\'
			LIMIT 1
		`, in.SpaceID, descPattern).Scan(&descClash)
		if err == nil {
			return CommitResult{}, ErrPathPrefixConflict
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return CommitResult{}, fmt.Errorf("check descendant collision %q: %w", op.Path, err)
		}

		var prevDeleted bool
		var prevSHA *string
		var prevSize int64
		hadRow := true
		err = tx.QueryRow(ctx, `
			SELECT deleted, blob_sha256, size_bytes
			FROM cloud.space_files
			WHERE space_id = $1 AND path = $2
			FOR UPDATE
		`, in.SpaceID, op.Path).Scan(&prevDeleted, &prevSHA, &prevSize)
		if errors.Is(err, pgx.ErrNoRows) {
			hadRow = false
		} else if err != nil {
			return CommitResult{}, fmt.Errorf("lock file for upsert %q: %w", op.Path, err)
		}

		shaVal := EmptyFileSHA256
		if op.SHA256 != nil {
			shaVal = *op.SHA256
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO cloud.space_files (space_id, path, deleted, blob_sha256, size_bytes, revision, updated_by, updated_at)
			VALUES ($1, $2, FALSE, $3, $4, $5, $6, now())
			ON CONFLICT (space_id, path) DO UPDATE SET
				deleted = FALSE,
				blob_sha256 = EXCLUDED.blob_sha256,
				size_bytes = EXCLUDED.size_bytes,
				revision = EXCLUDED.revision,
				updated_by = EXCLUDED.updated_by,
				updated_at = now()
		`, in.SpaceID, op.Path, shaVal, op.SizeBytes, nextRev, in.UserID); err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "uq_cloud_space_files_live_lower_path" {
				return CommitResult{}, ErrPathCaseConflict
			}
			return CommitResult{}, fmt.Errorf("upsert file %q: %w", op.Path, err)
		}

		if !hadRow || prevDeleted {
			storageDelta += op.SizeBytes
			activeDelta++
		} else {
			storageDelta += op.SizeBytes - prevSize
			if prevSHA != nil && prevSize > 0 && *prevSHA != EmptyFileSHA256 && *prevSHA != shaVal {
				oldSHAs[*prevSHA] = struct{}{}
			}
		}
	}

	newSpaceBytes := spaceStorageBytes + storageDelta
	newActiveCount := activeFileCount + activeDelta
	if newSpaceBytes < 0 {
		newSpaceBytes = 0
	}
	if newActiveCount < 0 {
		newActiveCount = 0
	}
	if newActiveCount > in.Quota.MaxActiveFilesPerSpace {
		return CommitResult{}, ErrActiveFileLimit
	}
	if storageDelta > 0 {
		if newSpaceBytes > in.Quota.MaxSpaceBytes {
			return CommitResult{}, ErrQuotaExceeded
		}
		ownerUsedBytes, _, err := queryOwnerUsage(ctx, tx, access.BillingOwnerID)
		if err != nil {
			return CommitResult{}, err
		}
		if ownerUsedBytes+storageDelta > in.Quota.MaxUserBytes {
			return CommitResult{}, ErrQuotaExceeded
		}
	}

	if len(oldSHAs) > 0 {
		sortedOld := make([]string, 0, len(oldSHAs))
		for sha := range oldSHAs {
			sortedOld = append(sortedOld, sha)
		}
		sort.Strings(sortedOld)
		for _, sha := range sortedOld {
			if _, err := tx.Exec(ctx, `
				UPDATE cloud.blobs b
				SET unreferenced_at = now()
				WHERE b.space_id = $1 AND b.sha256 = $2 AND b.unreferenced_at IS NULL
				  AND NOT EXISTS (
				    SELECT 1 FROM cloud.space_files f
				    WHERE f.space_id = $1 AND f.deleted = FALSE AND f.size_bytes > 0 AND f.blob_sha256 = $2
				  )
			`, in.SpaceID, sha); err != nil {
				return CommitResult{}, fmt.Errorf("mark unreferenced blob %s: %w", sha, err)
			}
		}
	}

	if in.SpaceName != nil {
		if _, err := tx.Exec(ctx, `
			UPDATE cloud.spaces
			SET head_revision = $2, storage_bytes = $3, active_file_count = $4, name = $5, updated_at = now()
			WHERE id = $1
		`, in.SpaceID, nextRev, newSpaceBytes, newActiveCount, *in.SpaceName); err != nil {
			return CommitResult{}, fmt.Errorf("update space header with name: %w", err)
		}
	} else {
		if _, err := tx.Exec(ctx, `
			UPDATE cloud.spaces
			SET head_revision = $2, storage_bytes = $3, active_file_count = $4, updated_at = now()
			WHERE id = $1
		`, in.SpaceID, nextRev, newSpaceBytes, newActiveCount); err != nil {
			return CommitResult{}, fmt.Errorf("update space header: %w", err)
		}
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO cloud.space_revisions (space_id, revision, author_user_id, device_id, idempotency_key, request_hash, ops_count)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
	`, in.SpaceID, nextRev, in.UserID, in.DeviceID, in.IdempotencyKey, in.RequestHash, len(in.Ops)); err != nil {
		return CommitResult{}, fmt.Errorf("insert space revision: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return CommitResult{}, fmt.Errorf("commit space revision tx: %w", err)
	}

	return CommitResult{
		Revision:         nextRev,
		HeadRevision:     nextRev,
		StorageBytes:     newSpaceBytes,
		IdempotentReplay: false,
	}, nil
}

func (s *PostgresStore) SweepExpiredForGC(ctx context.Context, pendingBefore, unreferencedBefore, deletedSpaceBefore time.Time, batchSize int) (int, error) {
	if batchSize <= 0 {
		batchSize = DefaultGCBatchSize
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return 0, fmt.Errorf("begin gc sweep tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	total := 0

	var sweptPending int
	if err := tx.QueryRow(ctx, `
		WITH candidate_spaces AS (
			SELECT id FROM cloud.spaces
			WHERE id IN (
				SELECT DISTINCT space_id FROM cloud.blobs
				WHERE state = 'pending' AND created_at < $1
			)
			ORDER BY id ASC
			FOR UPDATE SKIP LOCKED
			LIMIT $2
		),
		deleted_blobs AS (
			DELETE FROM cloud.blobs b
			USING candidate_spaces cs
			WHERE b.space_id = cs.id
			  AND b.state = 'pending'
			  AND b.created_at < $1
			RETURNING b.storage_key
		),
		enqueued AS (
			INSERT INTO cloud.blob_gc_queue (storage_key)
			SELECT storage_key FROM deleted_blobs
			RETURNING id
		)
		SELECT COUNT(*) FROM enqueued
	`, pendingBefore, batchSize).Scan(&sweptPending); err != nil {
		return 0, fmt.Errorf("sweep pending blobs: %w", err)
	}
	total += sweptPending

	var sweptUnref int
	if err := tx.QueryRow(ctx, `
		WITH candidate_spaces AS (
			SELECT id FROM cloud.spaces
			WHERE id IN (
				SELECT DISTINCT space_id FROM cloud.blobs
				WHERE unreferenced_at IS NOT NULL AND unreferenced_at < $1
			)
			ORDER BY id ASC
			FOR UPDATE SKIP LOCKED
			LIMIT $2
		),
		deleted_blobs AS (
			DELETE FROM cloud.blobs b
			USING candidate_spaces cs
			WHERE b.space_id = cs.id
			  AND b.unreferenced_at IS NOT NULL
			  AND b.unreferenced_at < $1
			  AND NOT EXISTS (
			    SELECT 1 FROM cloud.space_files f
			    WHERE f.space_id = b.space_id AND f.deleted = FALSE AND f.size_bytes > 0 AND f.blob_sha256 = b.sha256
			  )
			RETURNING b.storage_key
		),
		enqueued AS (
			INSERT INTO cloud.blob_gc_queue (storage_key)
			SELECT storage_key FROM deleted_blobs
			RETURNING id
		)
		SELECT COUNT(*) FROM enqueued
	`, unreferencedBefore, batchSize).Scan(&sweptUnref); err != nil {
		return 0, fmt.Errorf("sweep unreferenced blobs: %w", err)
	}
	total += sweptUnref

	var sweptSpaces int
	if err := tx.QueryRow(ctx, `
		WITH expired_spaces AS (
			SELECT id FROM cloud.spaces
			WHERE deleted_at IS NOT NULL AND deleted_at < $1
			ORDER BY id ASC
			FOR UPDATE SKIP LOCKED
			LIMIT $2
		),
		enqueued AS (
			INSERT INTO cloud.blob_gc_queue (storage_key)
			SELECT b.storage_key
			FROM cloud.blobs b
			JOIN expired_spaces es ON es.id = b.space_id
			RETURNING id
		),
		purged AS (
			DELETE FROM cloud.spaces s
			USING expired_spaces es
			WHERE s.id = es.id
			RETURNING s.id
		)
		SELECT (SELECT COUNT(*) FROM enqueued) + (SELECT COUNT(*) FROM purged)
	`, deletedSpaceBefore, batchSize).Scan(&sweptSpaces); err != nil {
		return 0, fmt.Errorf("sweep deleted spaces: %w", err)
	}
	total += sweptSpaces

	if err := tx.Commit(ctx); err != nil {
		return 0, fmt.Errorf("commit gc sweep tx: %w", err)
	}
	return total, nil
}

func (s *PostgresStore) ListGCQueue(ctx context.Context, limit int) ([]GCQueueItem, error) {
	if limit <= 0 {
		limit = DefaultGCBatchSize
	}
	rows, err := s.pool.Query(ctx, `
		SELECT id, storage_key
		FROM cloud.blob_gc_queue
		ORDER BY id ASC
		LIMIT $1
	`, limit)
	if err != nil {
		return nil, fmt.Errorf("list gc queue: %w", err)
	}
	defer rows.Close()
	items := make([]GCQueueItem, 0, min(limit, 64))
	for rows.Next() {
		var it GCQueueItem
		if err := rows.Scan(&it.ID, &it.StorageKey); err != nil {
			return nil, fmt.Errorf("scan gc queue item: %w", err)
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate gc queue: %w", err)
	}
	return items, nil
}

func (s *PostgresStore) DeleteGCQueueItem(ctx context.Context, id int64) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM cloud.blob_gc_queue WHERE id = $1`, id)
	if err != nil {
		return fmt.Errorf("delete gc queue item %d: %w", id, err)
	}
	return nil
}

func lockBillingOwner(ctx context.Context, tx pgx.Tx, billingOwnerID string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('sync_owner:' || $1, 0))`, billingOwnerID)
	if err != nil {
		return fmt.Errorf("acquire billing owner advisory lock: %w", err)
	}
	return nil
}

func queryOwnerUsage(ctx context.Context, tx pgx.Tx, billingOwnerID string) (usedBytes int64, spaceCount int, err error) {
	err = tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(storage_bytes), 0), COUNT(*)
		FROM cloud.spaces
		WHERE billing_owner_id = $1 AND deleted_at IS NULL
	`, billingOwnerID).Scan(&usedBytes, &spaceCount)
	if err != nil {
		return 0, 0, fmt.Errorf("query owner usage: %w", err)
	}
	return usedBytes, spaceCount, nil
}

func escapeLike(raw string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(raw)
}

package session

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound            = errors.New("session not found")
	ErrUpstreamUnavailable = errors.New("auth upstream unavailable")
)

type UserProfile struct {
	ID          string  `json:"id"`
	Email       *string `json:"email"`
	DisplayName *string `json:"displayName"`
	AvatarURL   *string `json:"avatarUrl"`
	Provider    string  `json:"provider"`
}

type SessionRecord struct {
	IDHash           []byte
	UserID           string
	Email            *string
	DisplayName      *string
	AvatarURL        *string
	Provider         string
	AccessTokenEnc   []byte
	RefreshTokenEnc  []byte
	AccessExpiresAt  time.Time
	SessionTTL       time.Duration
	SessionExpiresAt time.Time
	LastSeenAt       time.Time
}

type RefreshedUpdate struct {
	AccessTokenEnc  []byte
	RefreshTokenEnc []byte
	AccessExpiresAt time.Time
	SessionTTL      time.Duration
	Email           *string
	DisplayName     *string
	AvatarURL       *string
}

type DeletedTokens struct {
	AccessTokenEnc  []byte
	AccessExpiresAt time.Time
}

type Store interface {
	Insert(ctx context.Context, rec SessionRecord) error
	Get(ctx context.Context, idHash []byte) (*SessionRecord, error)
	AcquireRefreshLease(ctx context.Context, idHash []byte, leaseDuration time.Duration) (*SessionRecord, bool, error)
	ReleaseRefreshLease(ctx context.Context, idHash []byte) error
	UpdateRefreshed(ctx context.Context, idHash []byte, oldRefreshEnc []byte, update RefreshedUpdate) (bool, error)
	DeleteReturning(ctx context.Context, idHash []byte) (*DeletedTokens, error)
	TouchLastSeen(ctx context.Context, idHash []byte) error
	DeleteExpiredBatch(ctx context.Context, limit int) (int64, error)
}

type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore {
	return &PostgresStore{pool: pool}
}

func (s *PostgresStore) Insert(ctx context.Context, rec SessionRecord) error {
	ttlMs := rec.SessionTTL.Milliseconds()
	if ttlMs <= 0 {
		ttlMs = SessionTTL.Milliseconds()
	}
	_, err := s.pool.Exec(ctx, `
		INSERT INTO cloud.sessions (
			id, user_id, email, display_name, avatar_url, provider,
			access_token_enc, refresh_token_enc, access_expires_at, session_expires_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + ($10::bigint * interval '1 millisecond'))
	`,
		rec.IDHash,
		rec.UserID,
		rec.Email,
		rec.DisplayName,
		rec.AvatarURL,
		rec.Provider,
		rec.AccessTokenEnc,
		rec.RefreshTokenEnc,
		rec.AccessExpiresAt,
		ttlMs,
	)
	if err != nil {
		return fmt.Errorf("insert session: %w", err)
	}
	return nil
}

func (s *PostgresStore) Get(ctx context.Context, idHash []byte) (*SessionRecord, error) {
	row := s.pool.QueryRow(ctx, `
		SELECT id, user_id::text, email, display_name, avatar_url, provider,
		       access_token_enc, refresh_token_enc, access_expires_at, session_expires_at, last_seen_at
		FROM cloud.sessions
		WHERE id = $1 AND session_expires_at > now()
	`, idHash)
	var rec SessionRecord
	err := row.Scan(
		&rec.IDHash,
		&rec.UserID,
		&rec.Email,
		&rec.DisplayName,
		&rec.AvatarURL,
		&rec.Provider,
		&rec.AccessTokenEnc,
		&rec.RefreshTokenEnc,
		&rec.AccessExpiresAt,
		&rec.SessionExpiresAt,
		&rec.LastSeenAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("get session: %w", err)
	}
	return &rec, nil
}

func (s *PostgresStore) AcquireRefreshLease(ctx context.Context, idHash []byte, leaseDuration time.Duration) (*SessionRecord, bool, error) {
	row := s.pool.QueryRow(ctx, `
		UPDATE cloud.sessions
		SET refreshing_until = now() + ($2::bigint * interval '1 millisecond')
		WHERE id = $1
		  AND session_expires_at > now()
		  AND (refreshing_until IS NULL OR refreshing_until < now())
		RETURNING id, user_id::text, email, display_name, avatar_url, provider,
		          access_token_enc, refresh_token_enc, access_expires_at, session_expires_at, last_seen_at
	`, idHash, leaseDuration.Milliseconds())
	var rec SessionRecord
	err := row.Scan(
		&rec.IDHash,
		&rec.UserID,
		&rec.Email,
		&rec.DisplayName,
		&rec.AvatarURL,
		&rec.Provider,
		&rec.AccessTokenEnc,
		&rec.RefreshTokenEnc,
		&rec.AccessExpiresAt,
		&rec.SessionExpiresAt,
		&rec.LastSeenAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		var exists bool
		checkErr := s.pool.QueryRow(ctx, `
			SELECT EXISTS(SELECT 1 FROM cloud.sessions WHERE id = $1 AND session_expires_at > now())
		`, idHash).Scan(&exists)
		if checkErr != nil {
			return nil, false, fmt.Errorf("check session existence after lease miss: %w", checkErr)
		}
		if !exists {
			return nil, false, ErrNotFound
		}
		return nil, false, nil
	}
	if err != nil {
		return nil, false, fmt.Errorf("acquire refresh lease: %w", err)
	}
	return &rec, true, nil
}

func (s *PostgresStore) ReleaseRefreshLease(ctx context.Context, idHash []byte) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE cloud.sessions SET refreshing_until = NULL WHERE id = $1
	`, idHash)
	if err != nil {
		return fmt.Errorf("release refresh lease: %w", err)
	}
	return nil
}

func (s *PostgresStore) UpdateRefreshed(ctx context.Context, idHash []byte, oldRefreshEnc []byte, update RefreshedUpdate) (bool, error) {
	ttlMs := update.SessionTTL.Milliseconds()
	if ttlMs <= 0 {
		ttlMs = SessionTTL.Milliseconds()
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE cloud.sessions
		SET access_token_enc = $2,
		    refresh_token_enc = $3,
		    access_expires_at = $4,
		    session_expires_at = now() + ($5::bigint * interval '1 millisecond'),
		    email = $6,
		    display_name = $7,
		    avatar_url = $8,
		    refreshing_until = NULL,
		    updated_at = now(),
		    last_seen_at = now()
		WHERE id = $1 AND refresh_token_enc = $9
	`,
		idHash,
		update.AccessTokenEnc,
		update.RefreshTokenEnc,
		update.AccessExpiresAt,
		ttlMs,
		update.Email,
		update.DisplayName,
		update.AvatarURL,
		oldRefreshEnc,
	)
	if err != nil {
		return false, fmt.Errorf("update refreshed session: %w", err)
	}
	return tag.RowsAffected() > 0, nil
}

func (s *PostgresStore) DeleteReturning(ctx context.Context, idHash []byte) (*DeletedTokens, error) {
	row := s.pool.QueryRow(ctx, `
		DELETE FROM cloud.sessions
		WHERE id = $1
		RETURNING access_token_enc, access_expires_at
	`, idHash)
	var out DeletedTokens
	err := row.Scan(&out.AccessTokenEnc, &out.AccessExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("delete session: %w", err)
	}
	return &out, nil
}

func (s *PostgresStore) TouchLastSeen(ctx context.Context, idHash []byte) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE cloud.sessions SET last_seen_at = now() WHERE id = $1
	`, idHash)
	if err != nil {
		return fmt.Errorf("touch last_seen_at: %w", err)
	}
	return nil
}

func (s *PostgresStore) DeleteExpiredBatch(ctx context.Context, limit int) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
		DELETE FROM cloud.sessions
		WHERE id IN (
			SELECT id FROM cloud.sessions
			WHERE session_expires_at < now()
			LIMIT $1
			FOR UPDATE SKIP LOCKED
		)
	`, limit)
	if err != nil {
		return 0, fmt.Errorf("delete expired sessions batch: %w", err)
	}
	return tag.RowsAffected(), nil
}

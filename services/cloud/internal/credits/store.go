package credits

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrInsufficientCredits = errors.New("insufficient credits")
	ErrTooManyConcurrent   = errors.New("too many concurrent llm requests")
	ErrSessionRevoked      = errors.New("session revoked or expired")
	ErrReservationNotFound = errors.New("reservation not found")
)

type Balance struct {
	BalanceMicro      int64 `json:"balanceMicro"`
	ReservedMicro     int64 `json:"reservedMicro"`
	InitialGrantMicro int64 `json:"initialGrantMicro"`
	Scale             int64 `json:"scale"`
	Currency          string `json:"currency"`
}

type ReserveRequest struct {
	ReservationID       string
	UserID              string
	SessionIDHash       []byte
	Provider            string
	ModelID             string
	InitialGrantMicro   int64
	MinRequiredMicro    int64
	DesiredReserveMicro int64
	MaxConcurrent       int
	TTL                 time.Duration
}

type ReserveResult struct {
	ReservationID string
	ReservedMicro int64
	BalanceMicro  int64
}

type SettleRequest struct {
	ReservationID  string
	UserID         string
	ActualMicro    int64
	Usage          Usage
	SettlementMode string
}

type SettleResult struct {
	DebitedMicro     int64
	UncollectedMicro int64
	BalanceMicro     int64
	AlreadyFinalized bool
}

type Store interface {
	EnsureAccountWithGrant(ctx context.Context, userID string, initialGrantMicro int64) (Balance, error)
	Reserve(ctx context.Context, req ReserveRequest) (ReserveResult, error)
	Settle(ctx context.Context, req SettleRequest) (SettleResult, error)
	Release(ctx context.Context, userID, reservationID string) error
	ExpireStaleReservations(ctx context.Context, batchSize int) (int, error)
}

type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(pool *pgxpool.Pool) *PostgresStore {
	return &PostgresStore{pool: pool}
}

func (s *PostgresStore) EnsureAccountWithGrant(ctx context.Context, userID string, initialGrantMicro int64) (Balance, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Balance{}, fmt.Errorf("begin ensure grant tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if err := ensureAccountTx(ctx, tx, userID, initialGrantMicro); err != nil {
		return Balance{}, err
	}

	var balanceMicro, reservedMicro int64
	err = tx.QueryRow(ctx, `
		SELECT balance_micro, reserved_micro
		FROM cloud.credit_accounts
		WHERE user_id = $1
	`, userID).Scan(&balanceMicro, &reservedMicro)
	if err != nil {
		return Balance{}, fmt.Errorf("read credit account: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return Balance{}, fmt.Errorf("commit ensure grant tx: %w", err)
	}
	return Balance{
		BalanceMicro:      balanceMicro,
		ReservedMicro:     reservedMicro,
		InitialGrantMicro: initialGrantMicro,
		Scale:             MicroCreditsPerCredit,
		Currency:          CurrencyCredits,
	}, nil
}

func (s *PostgresStore) Reserve(ctx context.Context, req ReserveRequest) (ReserveResult, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ReserveResult{}, fmt.Errorf("begin reserve tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if len(req.SessionIDHash) > 0 {
		var exists int
		err := tx.QueryRow(ctx, `
			SELECT 1
			FROM cloud.sessions
			WHERE id = $1 AND user_id = $2 AND session_expires_at > now()
		`, req.SessionIDHash, req.UserID).Scan(&exists)
		if errors.Is(err, pgx.ErrNoRows) {
			return ReserveResult{}, ErrSessionRevoked
		}
		if err != nil {
			return ReserveResult{}, fmt.Errorf("verify active session: %w", err)
		}
	}

	if err := ensureAccountTx(ctx, tx, req.UserID, req.InitialGrantMicro); err != nil {
		return ReserveResult{}, err
	}

	var balanceMicro, reservedTotal int64
	err = tx.QueryRow(ctx, `
		SELECT balance_micro, reserved_micro
		FROM cloud.credit_accounts
		WHERE user_id = $1
		FOR UPDATE
	`, req.UserID).Scan(&balanceMicro, &reservedTotal)
	if err != nil {
		return ReserveResult{}, fmt.Errorf("lock credit account: %w", err)
	}

	var activeHeld int
	err = tx.QueryRow(ctx, `
		SELECT COUNT(*)
		FROM cloud.credit_reservations
		WHERE user_id = $1 AND status = 'held' AND expires_at > now()
	`, req.UserID).Scan(&activeHeld)
	if err != nil {
		return ReserveResult{}, fmt.Errorf("count active reservations: %w", err)
	}
	if req.MaxConcurrent > 0 && activeHeld >= req.MaxConcurrent {
		return ReserveResult{}, ErrTooManyConcurrent
	}

	minRequired := max(int64(1), req.MinRequiredMicro)
	if balanceMicro < minRequired {
		return ReserveResult{}, ErrInsufficientCredits
	}
	reserved := min(balanceMicro, max(minRequired, req.DesiredReserveMicro))
	if reserved < minRequired {
		return ReserveResult{}, ErrInsufficientCredits
	}

	newBalance := balanceMicro - reserved
	_, err = tx.Exec(ctx, `
		UPDATE cloud.credit_accounts
		SET balance_micro = $2,
		    reserved_micro = reserved_micro + $3,
		    updated_at = now()
		WHERE user_id = $1
	`, req.UserID, newBalance, reserved)
	if err != nil {
		return ReserveResult{}, fmt.Errorf("deduct reserved balance: %w", err)
	}

	ttlSecs := req.TTL.Seconds()
	if ttlSecs <= 0 {
		ttlSecs = (15 * time.Minute).Seconds()
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO cloud.credit_reservations (
			id, user_id, provider, model_id, reserved_micro, status, expires_at
		) VALUES (
			$1, $2, $3, $4, $5, 'held', now() + make_interval(secs => $6::double precision)
		)
	`, req.ReservationID, req.UserID, req.Provider, req.ModelID, reserved, ttlSecs)
	if err != nil {
		return ReserveResult{}, fmt.Errorf("insert reservation: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return ReserveResult{}, fmt.Errorf("commit reserve tx: %w", err)
	}
	return ReserveResult{
		ReservationID: req.ReservationID,
		ReservedMicro: reserved,
		BalanceMicro:  newBalance,
	}, nil
}

func (s *PostgresStore) Settle(ctx context.Context, req SettleRequest) (SettleResult, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return SettleResult{}, fmt.Errorf("begin settle tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var balanceMicro, reservedTotal int64
	err = tx.QueryRow(ctx, `
		SELECT balance_micro, reserved_micro
		FROM cloud.credit_accounts
		WHERE user_id = $1
		FOR UPDATE
	`, req.UserID).Scan(&balanceMicro, &reservedTotal)
	if err != nil {
		return SettleResult{}, fmt.Errorf("lock credit account for settle: %w", err)
	}

	var status, provider, modelID string
	var reservedMicro int64
	err = tx.QueryRow(ctx, `
		SELECT status, reserved_micro, provider, model_id
		FROM cloud.credit_reservations
		WHERE id = $1 AND user_id = $2
		FOR UPDATE
	`, req.ReservationID, req.UserID).Scan(&status, &reservedMicro, &provider, &modelID)
	if errors.Is(err, pgx.ErrNoRows) {
		return SettleResult{}, ErrReservationNotFound
	}
	if err != nil {
		return SettleResult{}, fmt.Errorf("lock reservation for settle: %w", err)
	}

	if status == "settled" || status == "released" {
		if err := tx.Commit(ctx); err != nil {
			return SettleResult{}, fmt.Errorf("commit idempotent settle: %w", err)
		}
		return SettleResult{
			BalanceMicro:     balanceMicro,
			AlreadyFinalized: true,
		}, nil
	}

	actual := max(int64(0), req.ActualMicro)
	var newBalance, newReserved, debited, uncollected int64

	switch status {
	case "held":
		newReserved = max(int64(0), reservedTotal-reservedMicro)
		if actual <= reservedMicro {
			refund := reservedMicro - actual
			newBalance = balanceMicro + refund
			debited = actual
		} else {
			extra := actual - reservedMicro
			extraDebited := min(extra, balanceMicro)
			newBalance = balanceMicro - extraDebited
			debited = reservedMicro + extraDebited
			uncollected = extra - extraDebited
		}
	case "expired":
		newReserved = reservedTotal
		debited = min(actual, balanceMicro)
		newBalance = balanceMicro - debited
		uncollected = actual - debited
	default:
		return SettleResult{}, fmt.Errorf("unexpected reservation status %q", status)
	}

	_, err = tx.Exec(ctx, `
		UPDATE cloud.credit_accounts
		SET balance_micro = $2,
		    reserved_micro = $3,
		    updated_at = now()
		WHERE user_id = $1
	`, req.UserID, newBalance, newReserved)
	if err != nil {
		return SettleResult{}, fmt.Errorf("update account on settle: %w", err)
	}

	_, err = tx.Exec(ctx, `
		UPDATE cloud.credit_reservations
		SET status = 'settled', settled_at = now()
		WHERE id = $1
	`, req.ReservationID)
	if err != nil {
		return SettleResult{}, fmt.Errorf("mark reservation settled: %w", err)
	}

	metaMap := map[string]any{
		"settlement_mode": req.SettlementMode,
	}
	if uncollected > 0 {
		metaMap["uncollected_micro"] = uncollected
	}
	if status == "expired" {
		metaMap["settled_after_expiry"] = true
	}
	metaJSON, err := json.Marshal(metaMap)
	if err != nil {
		return SettleResult{}, fmt.Errorf("marshal ledger metadata: %w", err)
	}

	_, err = tx.Exec(ctx, `
		INSERT INTO cloud.credit_ledger (
			user_id, entry_type, delta_micro, balance_after_micro, reference_id,
			provider, model_id, prompt_tokens, cache_hit_tokens, cache_miss_tokens,
			completion_tokens, metadata
		) VALUES (
			$1, 'usage_debit', $2, $3, $4,
			$5, $6, $7, $8, $9,
			$10, $11::jsonb
		)
		ON CONFLICT (entry_type, reference_id) DO NOTHING
	`, req.UserID, -debited, newBalance, req.ReservationID,
		provider, modelID, req.Usage.PromptTokens, req.Usage.CacheHitTokens, req.Usage.CacheMissTokens,
		req.Usage.CompletionTokens, string(metaJSON))
	if err != nil {
		return SettleResult{}, fmt.Errorf("insert usage ledger entry: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return SettleResult{}, fmt.Errorf("commit settle tx: %w", err)
	}
	return SettleResult{
		DebitedMicro:     debited,
		UncollectedMicro: uncollected,
		BalanceMicro:     newBalance,
	}, nil
}

func (s *PostgresStore) Release(ctx context.Context, userID, reservationID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin release tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var balanceMicro, reservedTotal int64
	err = tx.QueryRow(ctx, `
		SELECT balance_micro, reserved_micro
		FROM cloud.credit_accounts
		WHERE user_id = $1
		FOR UPDATE
	`, userID).Scan(&balanceMicro, &reservedTotal)
	if err != nil {
		return fmt.Errorf("lock credit account for release: %w", err)
	}

	var status string
	var reservedMicro int64
	err = tx.QueryRow(ctx, `
		SELECT status, reserved_micro
		FROM cloud.credit_reservations
		WHERE id = $1 AND user_id = $2
		FOR UPDATE
	`, reservationID, userID).Scan(&status, &reservedMicro)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("lock reservation for release: %w", err)
	}
	if status != "held" {
		return tx.Commit(ctx)
	}

	_, err = tx.Exec(ctx, `
		UPDATE cloud.credit_accounts
		SET balance_micro = balance_micro + $2,
		    reserved_micro = GREATEST(0, reserved_micro - $2),
		    updated_at = now()
		WHERE user_id = $1
	`, userID, reservedMicro)
	if err != nil {
		return fmt.Errorf("refund released reservation: %w", err)
	}

	_, err = tx.Exec(ctx, `
		UPDATE cloud.credit_reservations
		SET status = 'released', settled_at = now()
		WHERE id = $1
	`, reservationID)
	if err != nil {
		return fmt.Errorf("mark reservation released: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit release tx: %w", err)
	}
	return nil
}

func (s *PostgresStore) ExpireStaleReservations(ctx context.Context, batchSize int) (int, error) {
	if batchSize <= 0 {
		batchSize = 100
	}
	rows, err := s.pool.Query(ctx, `
		SELECT DISTINCT user_id::text
		FROM cloud.credit_reservations
		WHERE status = 'held' AND expires_at <= now()
		LIMIT $1
	`, batchSize)
	if err != nil {
		return 0, fmt.Errorf("query stale reservation users: %w", err)
	}
	var userIDs []string
	for rows.Next() {
		var uid string
		if err := rows.Scan(&uid); err != nil {
			rows.Close()
			return 0, fmt.Errorf("scan stale user id: %w", err)
		}
		userIDs = append(userIDs, uid)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()

	totalExpiredCount := 0
	for _, uid := range userIDs {
		expiredCount, err := s.expireForUser(ctx, uid)
		if err != nil {
			return totalExpiredCount, err
		}
		totalExpiredCount += expiredCount
	}
	return totalExpiredCount, nil
}

func (s *PostgresStore) expireForUser(ctx context.Context, userID string) (int, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return 0, fmt.Errorf("begin expire tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var balanceMicro int64
	err = tx.QueryRow(ctx, `
		SELECT balance_micro
		FROM cloud.credit_accounts
		WHERE user_id = $1
		FOR UPDATE
	`, userID).Scan(&balanceMicro)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("lock credit account for gc: %w", err)
	}

	rows, err := tx.Query(ctx, `
		UPDATE cloud.credit_reservations
		SET status = 'expired', settled_at = now()
		WHERE user_id = $1 AND status = 'held' AND expires_at <= now()
		RETURNING reserved_micro
	`, userID)
	if err != nil {
		return 0, fmt.Errorf("expire stale reservations: %w", err)
	}
	var count int
	var refundTotal int64
	for rows.Next() {
		var amount int64
		if err := rows.Scan(&amount); err != nil {
			rows.Close()
			return 0, err
		}
		refundTotal += amount
		count++
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()

	if refundTotal > 0 {
		_, err = tx.Exec(ctx, `
			UPDATE cloud.credit_accounts
			SET balance_micro = balance_micro + $2,
			    reserved_micro = GREATEST(0, reserved_micro - $2),
			    updated_at = now()
			WHERE user_id = $1
		`, userID, refundTotal)
		if err != nil {
			return 0, fmt.Errorf("refund expired reservations: %w", err)
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return 0, fmt.Errorf("commit expire tx: %w", err)
	}
	return count, nil
}

func ensureAccountTx(ctx context.Context, tx pgx.Tx, userID string, initialGrantMicro int64) error {
	grant := max(int64(0), initialGrantMicro)
	var insertedUserID string
	err := tx.QueryRow(ctx, `
		INSERT INTO cloud.credit_accounts (user_id, balance_micro, reserved_micro)
		VALUES ($1::uuid, $2, 0)
		ON CONFLICT (user_id) DO NOTHING
		RETURNING user_id::text
	`, userID, grant).Scan(&insertedUserID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("insert credit account: %w", err)
	}

	_, err = tx.Exec(ctx, `
		INSERT INTO cloud.credit_ledger (
			user_id, entry_type, delta_micro, balance_after_micro, reference_id, metadata
		) VALUES (
			$1::uuid, 'signup_grant', $2, $3, $4::text, '{"reason":"initial_signup_grant"}'::jsonb
		)
		ON CONFLICT (entry_type, reference_id) DO NOTHING
	`, userID, grant, grant, userID)
	if err != nil {
		return fmt.Errorf("insert signup grant ledger: %w", err)
	}
	return nil
}

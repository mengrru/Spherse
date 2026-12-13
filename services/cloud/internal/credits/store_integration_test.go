//go:build integration

package credits

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
	"github.com/mengrru/Spherse/services/cloud/internal/db"
)

func TestPostgresCreditsStoreLifecycleAndConservation(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("new pool: %v", err)
	}
	defer pool.Close()

	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	userID, err := crypto.NewUUIDv4()
	if err != nil {
		t.Fatalf("uuid: %v", err)
	}
	store := NewPostgresStore(pool)
	svc := NewService(ServiceOptions{
		Store:             store,
		InitialGrantMicro: DefaultInitialGrantMicro,
	})

	bal1, err := svc.EnsureGrant(ctx, userID)
	if err != nil || bal1.BalanceMicro != DefaultInitialGrantMicro {
		t.Fatalf("first grant failed: %+v err=%v", bal1, err)
	}
	bal2, err := svc.EnsureGrant(ctx, userID)
	if err != nil || bal2.BalanceMicro != DefaultInitialGrantMicro {
		t.Fatalf("second idempotent grant failed: %+v err=%v", bal2, err)
	}

	res, err := svc.ReserveForCall(ctx, ReserveForCallInput{
		UserID:             userID,
		Provider:           "deepseek",
		ModelID:            "deepseek-flash",
		Pricing:            DefaultDeepSeekFlashPricing,
		EstimatedInputToks: 1000,
		RequestedMaxTokens: 2048,
	})
	if err != nil {
		t.Fatalf("reserve: %v", err)
	}

	settled, err := svc.Settle(ctx, SettleRequest{
		ReservationID:  res.ReservationID,
		UserID:         userID,
		ActualMicro:    500_000,
		Usage:          Usage{PromptTokens: 1000, CacheMissTokens: 1000, CompletionTokens: 375},
		SettlementMode: "exact",
	})
	if err != nil || settled.DebitedMicro != 500_000 || settled.BalanceMicro != DefaultInitialGrantMicro-500_000 {
		t.Fatalf("unexpected settle: %+v err=%v", settled, err)
	}

	res2, err := store.Reserve(ctx, ReserveRequest{
		ReservationID:       mustUUID(t),
		UserID:              userID,
		Provider:            "deepseek",
		ModelID:             "deepseek-flash",
		InitialGrantMicro:   DefaultInitialGrantMicro,
		MinRequiredMicro:    100_000,
		DesiredReserveMicro: 1_000_000,
		MaxConcurrent:       3,
		TTL:                 10 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("reserve2: %v", err)
	}
	time.Sleep(30 * time.Millisecond)
	expired, err := store.ExpireStaleReservations(ctx, 100)
	if err != nil || expired < 1 {
		t.Fatalf("expected stale reservation expired, got %d err=%v", expired, err)
	}
	lateSettle, err := svc.Settle(ctx, SettleRequest{
		ReservationID:  res2.ReservationID,
		UserID:         userID,
		ActualMicro:    250_000,
		SettlementMode: "exact",
	})
	if err != nil || lateSettle.DebitedMicro != 250_000 {
		t.Fatalf("expected expired->settled debit 250_000, got %+v err=%v", lateSettle, err)
	}

	var ledgerSum, balanceMicro, reservedMicro int64
	if err := pool.QueryRow(ctx, `SELECT COALESCE(SUM(delta_micro), 0) FROM cloud.credit_ledger WHERE user_id = $1`, userID).Scan(&ledgerSum); err != nil {
		t.Fatalf("sum ledger: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT balance_micro, reserved_micro FROM cloud.credit_accounts WHERE user_id = $1`, userID).Scan(&balanceMicro, &reservedMicro); err != nil {
		t.Fatalf("read account: %v", err)
	}
	if ledgerSum != balanceMicro+reservedMicro {
		t.Fatalf("conservation violated: ledger=%d balance+reserved=%d", ledgerSum, balanceMicro+reservedMicro)
	}
}

func mustUUID(t *testing.T) string {
	t.Helper()
	id, err := crypto.NewUUIDv4()
	if err != nil {
		t.Fatalf("uuid: %v", err)
	}
	return id
}

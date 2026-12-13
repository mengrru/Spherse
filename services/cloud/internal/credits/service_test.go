package credits

import (
	"bytes"
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

type memAccount struct {
	balance  int64
	reserved int64
}

type memReservation struct {
	id            string
	userID        string
	provider      string
	modelID       string
	reservedMicro int64
	status        string
	expiresAt     time.Time
}

type memLedgerEntry struct {
	userID      string
	entryType   string
	deltaMicro  int64
	referenceID string
	uncollected int64
}

type memoryStore struct {
	mu           sync.Mutex
	now          func() time.Time
	accounts     map[string]*memAccount
	reservations map[string]*memReservation
	ledger       []memLedgerEntry
	ledgerKeys   map[string]struct{}
	activeSIDs   map[string][]byte
}

func newMemoryStore() *memoryStore {
	return &memoryStore{
		now:          time.Now,
		accounts:     make(map[string]*memAccount),
		reservations: make(map[string]*memReservation),
		ledgerKeys:   make(map[string]struct{}),
		activeSIDs:   make(map[string][]byte),
	}
}

func (m *memoryStore) ensureAccountLocked(userID string, initialGrantMicro int64) *memAccount {
	if acc, ok := m.accounts[userID]; ok {
		return acc
	}
	grant := max(int64(0), initialGrantMicro)
	acc := &memAccount{balance: grant}
	m.accounts[userID] = acc
	key := "signup_grant|" + userID
	if _, exists := m.ledgerKeys[key]; !exists {
		m.ledgerKeys[key] = struct{}{}
		m.ledger = append(m.ledger, memLedgerEntry{
			userID:      userID,
			entryType:   "signup_grant",
			deltaMicro:  grant,
			referenceID: userID,
		})
	}
	return acc
}

func (m *memoryStore) EnsureAccountWithGrant(_ context.Context, userID string, initialGrantMicro int64) (Balance, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	acc := m.ensureAccountLocked(userID, initialGrantMicro)
	return Balance{
		BalanceMicro:      acc.balance,
		ReservedMicro:     acc.reserved,
		InitialGrantMicro: initialGrantMicro,
		Scale:             MicroCreditsPerCredit,
		Currency:          CurrencyCredits,
	}, nil
}

func (m *memoryStore) Reserve(_ context.Context, req ReserveRequest) (ReserveResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(req.SessionIDHash) > 0 {
		expected, ok := m.activeSIDs[req.UserID]
		if !ok || !bytes.Equal(expected, req.SessionIDHash) {
			return ReserveResult{}, ErrSessionRevoked
		}
	}
	acc := m.ensureAccountLocked(req.UserID, req.InitialGrantMicro)
	now := m.now()
	activeHeld := 0
	for _, r := range m.reservations {
		if r.userID == req.UserID && r.status == "held" && r.expiresAt.After(now) {
			activeHeld++
		}
	}
	if req.MaxConcurrent > 0 && activeHeld >= req.MaxConcurrent {
		return ReserveResult{}, ErrTooManyConcurrent
	}
	minRequired := max(int64(1), req.MinRequiredMicro)
	if acc.balance < minRequired {
		return ReserveResult{}, ErrInsufficientCredits
	}
	reserved := min(acc.balance, max(minRequired, req.DesiredReserveMicro))
	acc.balance -= reserved
	acc.reserved += reserved
	m.reservations[req.ReservationID] = &memReservation{
		id:            req.ReservationID,
		userID:        req.UserID,
		provider:      req.Provider,
		modelID:       req.ModelID,
		reservedMicro: reserved,
		status:        "held",
		expiresAt:     now.Add(req.TTL),
	}
	return ReserveResult{
		ReservationID: req.ReservationID,
		ReservedMicro: reserved,
		BalanceMicro:  acc.balance,
	}, nil
}

func (m *memoryStore) Settle(_ context.Context, req SettleRequest) (SettleResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	acc, ok := m.accounts[req.UserID]
	if !ok {
		return SettleResult{}, ErrReservationNotFound
	}
	res, ok := m.reservations[req.ReservationID]
	if !ok || res.userID != req.UserID {
		return SettleResult{}, ErrReservationNotFound
	}
	if res.status == "settled" || res.status == "released" {
		return SettleResult{BalanceMicro: acc.balance, AlreadyFinalized: true}, nil
	}
	actual := max(int64(0), req.ActualMicro)
	var debited, uncollected int64
	if res.status == "held" {
		acc.reserved = max(int64(0), acc.reserved-res.reservedMicro)
		if actual <= res.reservedMicro {
			acc.balance += res.reservedMicro - actual
			debited = actual
		} else {
			extra := actual - res.reservedMicro
			extraDebited := min(extra, acc.balance)
			acc.balance -= extraDebited
			debited = res.reservedMicro + extraDebited
			uncollected = extra - extraDebited
		}
	} else if res.status == "expired" {
		debited = min(actual, acc.balance)
		acc.balance -= debited
		uncollected = actual - debited
	}
	res.status = "settled"
	key := "usage_debit|" + req.ReservationID
	if _, exists := m.ledgerKeys[key]; !exists {
		m.ledgerKeys[key] = struct{}{}
		m.ledger = append(m.ledger, memLedgerEntry{
			userID:      req.UserID,
			entryType:   "usage_debit",
			deltaMicro:  -debited,
			referenceID: req.ReservationID,
			uncollected: uncollected,
		})
	}
	return SettleResult{
		DebitedMicro:     debited,
		UncollectedMicro: uncollected,
		BalanceMicro:     acc.balance,
	}, nil
}

func (m *memoryStore) Release(_ context.Context, userID, reservationID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	acc, ok := m.accounts[userID]
	if !ok {
		return nil
	}
	res, ok := m.reservations[reservationID]
	if !ok || res.userID != userID || res.status != "held" {
		return nil
	}
	acc.balance += res.reservedMicro
	acc.reserved = max(int64(0), acc.reserved-res.reservedMicro)
	res.status = "released"
	return nil
}

func (m *memoryStore) ExpireStaleReservations(_ context.Context, _ int) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	expired := 0
	for _, res := range m.reservations {
		if res.status == "held" && !res.expiresAt.After(now) {
			res.status = "expired"
			acc := m.accounts[res.userID]
			acc.balance += res.reservedMicro
			acc.reserved = max(int64(0), acc.reserved-res.reservedMicro)
			expired++
		}
	}
	return expired, nil
}

func (m *memoryStore) ledgerSum(userID string) int64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	var sum int64
	for _, entry := range m.ledger {
		if entry.userID == userID {
			sum += entry.deltaMicro
		}
	}
	return sum
}

func TestCalculateCostMicroPrecisionAndNoOverflow(t *testing.T) {
	cost := CalculateCostMicro(Usage{
		CacheHitTokens:   10,
		CacheMissTokens:  200,
		CompletionTokens: 100,
	}, DefaultDeepSeekFlashPricing)
	want := int64(10*4 + 200*200 + 100*800)
	if cost != want {
		t.Fatalf("expected %d, got %d", want, cost)
	}

	large := CalculateCostMicro(Usage{
		CacheMissTokens:  10_000_000,
		CompletionTokens: 10_000_000,
	}, DefaultDeepSeekFlashPricing)
	if large <= 0 {
		t.Fatalf("expected positive cost without overflow, got %d", large)
	}
}

func TestSignupGrantIdempotencyUnderConcurrency(t *testing.T) {
	store := newMemoryStore()
	svc := NewService(ServiceOptions{Store: store, InitialGrantMicro: DefaultInitialGrantMicro})

	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			bal, err := svc.EnsureGrant(context.Background(), "user-1")
			if err != nil {
				t.Errorf("ensure grant: %v", err)
			}
			if bal.BalanceMicro != DefaultInitialGrantMicro {
				t.Errorf("unexpected balance: %d", bal.BalanceMicro)
			}
		}()
	}
	wg.Wait()

	if len(store.ledger) != 1 {
		t.Fatalf("expected exactly 1 signup_grant ledger row, got %d", len(store.ledger))
	}
}

func TestReserveConcurrencyLimitAndSessionRevocation(t *testing.T) {
	store := newMemoryStore()
	sidHash := bytes.Repeat([]byte{1}, 32)
	store.activeSIDs["user-1"] = sidHash
	svc := NewService(ServiceOptions{
		Store:                store,
		InitialGrantMicro:    DefaultInitialGrantMicro,
		MaxConcurrentStreams: 2,
	})

	r1, err := svc.ReserveForCall(context.Background(), ReserveForCallInput{
		UserID:             "user-1",
		SessionIDHash:      sidHash,
		Provider:           "deepseek",
		ModelID:            "deepseek-flash",
		Pricing:            DefaultDeepSeekFlashPricing,
		EstimatedInputToks: 1000,
		RequestedMaxTokens: 4096,
	})
	if err != nil {
		t.Fatalf("reserve 1: %v", err)
	}
	r2, err := svc.ReserveForCall(context.Background(), ReserveForCallInput{
		UserID:             "user-1",
		SessionIDHash:      sidHash,
		Provider:           "deepseek",
		ModelID:            "deepseek-flash",
		Pricing:            DefaultDeepSeekFlashPricing,
		EstimatedInputToks: 1000,
		RequestedMaxTokens: 4096,
	})
	if err != nil {
		t.Fatalf("reserve 2: %v", err)
	}
	if _, err := svc.ReserveForCall(context.Background(), ReserveForCallInput{
		UserID:             "user-1",
		SessionIDHash:      sidHash,
		Provider:           "deepseek",
		ModelID:            "deepseek-flash",
		Pricing:            DefaultDeepSeekFlashPricing,
		EstimatedInputToks: 1000,
		RequestedMaxTokens: 4096,
	}); !errors.Is(err, ErrTooManyConcurrent) {
		t.Fatalf("expected ErrTooManyConcurrent, got %v", err)
	}

	delete(store.activeSIDs, "user-1")
	_ = svc.Release(context.Background(), "user-1", r1.ReservationID)
	_ = svc.Release(context.Background(), "user-1", r2.ReservationID)

	if _, err := svc.ReserveForCall(context.Background(), ReserveForCallInput{
		UserID:             "user-1",
		SessionIDHash:      sidHash,
		Provider:           "deepseek",
		ModelID:            "deepseek-flash",
		Pricing:            DefaultDeepSeekFlashPricing,
		EstimatedInputToks: 1000,
	}); !errors.Is(err, ErrSessionRevoked) {
		t.Fatalf("expected ErrSessionRevoked after logout, got %v", err)
	}
}

func TestReserveCapsUpstreamMaxTokensStrictlyToOwnReservation(t *testing.T) {
	store := newMemoryStore()
	svc := NewService(ServiceOptions{
		Store:             store,
		InitialGrantMicro: 1_000_000,
	})

	res, err := svc.ReserveForCall(context.Background(), ReserveForCallInput{
		UserID:             "user-low",
		Provider:           "deepseek",
		ModelID:            "deepseek-flash",
		Pricing:            DefaultDeepSeekFlashPricing,
		EstimatedInputToks: 1000,
		RequestedMaxTokens: 384000,
	})
	if err != nil {
		t.Fatalf("reserve low balance: %v", err)
	}
	if res.UpstreamMaxTokens != 1000 {
		t.Fatalf("expected upstream max_tokens=1000 for 800,000 micro remaining output budget, got %d", res.UpstreamMaxTokens)
	}

	if _, err := svc.ReserveForCall(context.Background(), ReserveForCallInput{
		UserID:             "user-low",
		Provider:           "deepseek",
		ModelID:            "deepseek-flash",
		Pricing:            DefaultDeepSeekFlashPricing,
		EstimatedInputToks: 100,
	}); !errors.Is(err, ErrInsufficientCredits) {
		t.Fatalf("expected second concurrent stream to fail 402 when balance=0, got %v", err)
	}
}

func TestSettleAfterExpiryStillDebitsAndConservesLedger(t *testing.T) {
	now := time.Date(2026, 12, 13, 10, 0, 0, 0, time.UTC)
	store := newMemoryStore()
	store.now = func() time.Time { return now }
	svc := NewService(ServiceOptions{
		Store:             store,
		InitialGrantMicro: 10_000_000,
		ReservationTTL:    15 * time.Minute,
	})

	res, err := svc.ReserveForCall(context.Background(), ReserveForCallInput{
		UserID:             "user-slow",
		Provider:           "deepseek",
		ModelID:            "deepseek-flash",
		Pricing:            DefaultDeepSeekFlashPricing,
		EstimatedInputToks: 1000,
		RequestedMaxTokens: 4096,
	})
	if err != nil {
		t.Fatalf("reserve: %v", err)
	}

	now = now.Add(20 * time.Minute)
	expired, err := store.ExpireStaleReservations(context.Background(), 100)
	if err != nil || expired != 1 {
		t.Fatalf("expected 1 expired reservation, got %d err=%v", expired, err)
	}

	settled, err := svc.Settle(context.Background(), SettleRequest{
		ReservationID:  res.ReservationID,
		UserID:         "user-slow",
		ActualMicro:    2_500_000,
		Usage:          Usage{PromptTokens: 1000, CacheMissTokens: 1000, CompletionTokens: 2875},
		SettlementMode: "exact",
	})
	if err != nil {
		t.Fatalf("settle after expiry: %v", err)
	}
	if settled.DebitedMicro != 2_500_000 || settled.BalanceMicro != 7_500_000 {
		t.Fatalf("unexpected settled result: %+v", settled)
	}

	acc := store.accounts["user-slow"]
	if sum := store.ledgerSum("user-slow"); sum != acc.balance+acc.reserved {
		t.Fatalf("ledger conservation violated: sum=%d balance+reserved=%d", sum, acc.balance+acc.reserved)
	}

	dup, err := svc.Settle(context.Background(), SettleRequest{
		ReservationID: res.ReservationID,
		UserID:        "user-slow",
		ActualMicro:   2_500_000,
	})
	if err != nil || !dup.AlreadyFinalized {
		t.Fatalf("expected idempotent settle, got %+v err=%v", dup, err)
	}
}

func TestReserveAllowsSmallRequestedMaxTokensBelowMinFloor(t *testing.T) {
	store := newMemoryStore()
	svc := NewService(ServiceOptions{
		Store:             store,
		InitialGrantMicro: DefaultInitialGrantMicro,
	})

	res, err := svc.ReserveForCall(context.Background(), ReserveForCallInput{
		UserID:             "user-small",
		Provider:           "deepseek",
		ModelID:            "deepseek-flash",
		Pricing:            DefaultDeepSeekFlashPricing,
		EstimatedInputToks: 200,
		RequestedMaxTokens: 16,
	})
	if err != nil {
		t.Fatalf("small max_tokens=16 should succeed when balance is ample, got %v", err)
	}
	if res.UpstreamMaxTokens != 16 {
		t.Fatalf("expected upstream max_tokens=16, got %d", res.UpstreamMaxTokens)
	}
}

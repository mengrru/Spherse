package credits

import (
	"context"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
)

const (
	DefaultReservationTTL       = 15 * time.Minute
	DefaultReserveOutputCap     = 16384
	DefaultMinOutputTokens      = 64
	DefaultGCInterval           = 1 * time.Minute
	DefaultGCBatchSize          = 100
	DefaultMaxConcurrentStreams = 3
)

type ServiceOptions struct {
	Store                Store
	InitialGrantMicro    int64
	MaxConcurrentStreams int
	ReservationTTL       time.Duration
	ReserveOutputCap     int
	MinOutputTokens      int
	GCInterval           time.Duration
	Logger               *slog.Logger
}

type Service struct {
	store                Store
	initialGrantMicro    int64
	maxConcurrentStreams int
	reservationTTL       time.Duration
	reserveOutputCap     int
	minOutputTokens      int
	gcInterval           time.Duration
	logger               *slog.Logger

	bgMu     sync.Mutex
	stopping bool
	bgWG     sync.WaitGroup
}

func NewService(opts ServiceOptions) *Service {
	grant := opts.InitialGrantMicro
	if grant < 0 {
		grant = DefaultInitialGrantMicro
	}
	maxConc := opts.MaxConcurrentStreams
	if maxConc <= 0 {
		maxConc = DefaultMaxConcurrentStreams
	}
	ttl := opts.ReservationTTL
	if ttl <= 0 {
		ttl = DefaultReservationTTL
	}
	outCap := opts.ReserveOutputCap
	if outCap <= 0 {
		outCap = DefaultReserveOutputCap
	}
	minOut := opts.MinOutputTokens
	if minOut <= 0 {
		minOut = DefaultMinOutputTokens
	}
	gcInterval := opts.GCInterval
	if gcInterval <= 0 {
		gcInterval = DefaultGCInterval
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	return &Service{
		store:                opts.Store,
		initialGrantMicro:    grant,
		maxConcurrentStreams: maxConc,
		reservationTTL:       ttl,
		reserveOutputCap:     outCap,
		minOutputTokens:      minOut,
		gcInterval:           gcInterval,
		logger:               logger,
	}
}

func (s *Service) EnsureGrant(ctx context.Context, userID string) (Balance, error) {
	return s.store.EnsureAccountWithGrant(ctx, userID, s.initialGrantMicro)
}

func (s *Service) GetBalance(ctx context.Context, userID string) (Balance, error) {
	return s.store.EnsureAccountWithGrant(ctx, userID, s.initialGrantMicro)
}

type ReserveForCallInput struct {
	UserID             string
	SessionIDHash      []byte
	Provider           string
	ModelID            string
	Pricing            Pricing
	EstimatedInputToks int
	RequestedMaxTokens int
	ModelMaxTokensCap  int
}

type ReserveForCallResult struct {
	ReservationID      string
	ReservedMicro      int64
	BalanceMicro       int64
	UpstreamMaxTokens  int
	EstimatedInputCost int64
}

func (s *Service) ReserveForCall(ctx context.Context, in ReserveForCallInput) (ReserveForCallResult, error) {
	estInputToks := max(1, in.EstimatedInputToks)
	estInputCost := CalculateCostMicro(Usage{CacheMissTokens: estInputToks}, in.Pricing)
	targetMaxOut := in.RequestedMaxTokens
	if targetMaxOut <= 0 {
		targetMaxOut = s.reserveOutputCap
	}
	if in.ModelMaxTokensCap > 0 && targetMaxOut > in.ModelMaxTokensCap {
		targetMaxOut = in.ModelMaxTokensCap
	}

	requiredMinOut := min(targetMaxOut, s.minOutputTokens)
	if requiredMinOut <= 0 {
		requiredMinOut = 1
	}
	minOutputCost := CalculateCostMicro(Usage{CompletionTokens: requiredMinOut}, in.Pricing)
	minRequired := saturatingAdd(estInputCost, minOutputCost)
	if minRequired <= 0 {
		minRequired = 1
	}

	reserveOutputToks := min(targetMaxOut, s.reserveOutputCap)
	if reserveOutputToks < requiredMinOut {
		reserveOutputToks = requiredMinOut
	}
	desiredReserve := saturatingAdd(estInputCost, CalculateCostMicro(Usage{CompletionTokens: reserveOutputToks}, in.Pricing))

	reservationID, err := crypto.NewUUIDv4()
	if err != nil {
		return ReserveForCallResult{}, fmt.Errorf("generate reservation id: %w", err)
	}

	res, err := s.store.Reserve(ctx, ReserveRequest{
		ReservationID:       reservationID,
		UserID:              in.UserID,
		SessionIDHash:       in.SessionIDHash,
		Provider:            in.Provider,
		ModelID:             in.ModelID,
		InitialGrantMicro:   s.initialGrantMicro,
		MinRequiredMicro:    minRequired,
		DesiredReserveMicro: desiredReserve,
		MaxConcurrent:       s.maxConcurrentStreams,
		TTL:                 s.reservationTTL,
	})
	if err != nil {
		return ReserveForCallResult{}, err
	}

	outputBudget := res.ReservedMicro - estInputCost
	affordableOut := AffordableOutputTokens(outputBudget, in.Pricing.OutputMicroPer1M)
	upstreamMaxTokens := min(targetMaxOut, affordableOut)
	if affordableOut < requiredMinOut || upstreamMaxTokens <= 0 {
		_ = s.store.Release(context.WithoutCancel(ctx), in.UserID, res.ReservationID)
		return ReserveForCallResult{}, ErrInsufficientCredits
	}

	return ReserveForCallResult{
		ReservationID:      res.ReservationID,
		ReservedMicro:      res.ReservedMicro,
		BalanceMicro:       res.BalanceMicro,
		UpstreamMaxTokens:  upstreamMaxTokens,
		EstimatedInputCost: estInputCost,
	}, nil
}

func (s *Service) Settle(ctx context.Context, req SettleRequest) (SettleResult, error) {
	return s.store.Settle(ctx, req)
}

func (s *Service) Release(ctx context.Context, userID, reservationID string) error {
	return s.store.Release(ctx, userID, reservationID)
}

func (s *Service) StartGC(ctx context.Context) {
	s.bgMu.Lock()
	if s.stopping {
		s.bgMu.Unlock()
		return
	}
	s.bgWG.Add(1)
	s.bgMu.Unlock()

	go func() {
		defer s.bgWG.Done()
		ticker := time.NewTicker(s.gcInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.runGCOnce(ctx)
			}
		}
	}()
}

func (s *Service) runGCOnce(ctx context.Context) {
	gcCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	expired, err := s.store.ExpireStaleReservations(gcCtx, DefaultGCBatchSize)
	if err != nil {
		s.logger.Warn("credit reservation gc failed", "err", err)
		return
	}
	if expired > 0 {
		s.logger.Info("expired stale credit reservations", "count", expired)
	}
}

func (s *Service) WaitBackground() {
	s.bgMu.Lock()
	s.stopping = true
	s.bgMu.Unlock()
	s.bgWG.Wait()
}

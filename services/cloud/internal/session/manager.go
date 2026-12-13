package session

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/sync/singleflight"

	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
	"github.com/mengrru/Spherse/services/cloud/internal/supabase"
)

const (
	SessionTTL         = 30 * 24 * time.Hour
	RefreshSkew        = 60 * time.Second
	RefreshLeaseTTL    = 15 * time.Second
	RefreshHTTPTimeout = 8 * time.Second
	LogoutHTTPTimeout  = 3 * time.Second
	TouchInterval      = 5 * time.Minute
	TouchTimeout       = 2 * time.Second
	GCInterval         = 1 * time.Hour
	GCBatchSize        = 1000
	MaxAvatarURLLength = 2048
	SIDRandomBytes     = 32
)

type AuthClient interface {
	RefreshToken(ctx context.Context, refreshToken string) (*supabase.TokenResponse, error)
	Logout(ctx context.Context, accessToken string) error
}

type ResolveResult struct {
	Authenticated bool
	User          *UserProfile
	AccessToken   string
	SessionIDHash []byte
	ClearCookie   bool
	RenewCookie   bool
}

type ManagerOptions struct {
	Store          Store
	KeyRing        *crypto.KeyRing
	AuthClient     AuthClient
	Verifier       supabase.TokenVerifier
	Logger         *slog.Logger
	AllowHTTPAvatar bool
	Now            func() time.Time
	LeaseBackoffs  []time.Duration
}

type Manager struct {
	store           Store
	keys            *crypto.KeyRing
	authClient      AuthClient
	verifier        supabase.TokenVerifier
	logger          *slog.Logger
	allowHTTPAvatar bool
	now             func() time.Time
	leaseBackoffs   []time.Duration

	sf       singleflight.Group
	bgMu     sync.Mutex
	stopping bool
	bgWG     sync.WaitGroup
	touchCh  chan struct{}
}

func NewManager(opts ManagerOptions) *Manager {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	backoffs := opts.LeaseBackoffs
	if len(backoffs) == 0 {
		backoffs = []time.Duration{150 * time.Millisecond, 300 * time.Millisecond, 600 * time.Millisecond}
	}
	return &Manager{
		store:           opts.Store,
		keys:            opts.KeyRing,
		authClient:      opts.AuthClient,
		verifier:        opts.Verifier,
		logger:          logger,
		allowHTTPAvatar: opts.AllowHTTPAvatar,
		now:             nowFn,
		leaseBackoffs:   backoffs,
		touchCh:         make(chan struct{}, 32),
	}
}

func SanitizeUserProfile(u supabase.User, provider string, allowHTTP bool) UserProfile {
	email := trimToPtr(u.Email)
	displayName := firstTrimmedPtr(
		u.UserMetadata.FullName,
		u.UserMetadata.Name,
		u.UserMetadata.UserName,
		u.Email,
	)
	avatarURL := sanitizeAvatarURL(u.UserMetadata.AvatarURL, allowHTTP)
	return UserProfile{
		ID:          strings.TrimSpace(u.ID),
		Email:       email,
		DisplayName: displayName,
		AvatarURL:   avatarURL,
		Provider:    strings.TrimSpace(provider),
	}
}

func (m *Manager) Create(ctx context.Context, tokenResp *supabase.TokenResponse, provider, previousRawSID string) (string, UserProfile, error) {
	claims, err := m.verifier.Verify(ctx, tokenResp.AccessToken)
	if err != nil {
		return "", UserProfile{}, fmt.Errorf("verify access token: %w", err)
	}
	if claims.Subject != tokenResp.User.ID {
		return "", UserProfile{}, errors.New("access token subject mismatch")
	}

	rawSID, err := crypto.RandomBase64URL(SIDRandomBytes)
	if err != nil {
		return "", UserProfile{}, fmt.Errorf("generate session id: %w", err)
	}
	sidHash := crypto.SHA256Bytes(rawSID)
	sidHex := hex.EncodeToString(sidHash)

	accessEnc, err := m.keys.Encrypt("access", sidHex, []byte(tokenResp.AccessToken))
	if err != nil {
		return "", UserProfile{}, fmt.Errorf("encrypt access token: %w", err)
	}
	refreshEnc, err := m.keys.Encrypt("refresh", sidHex, []byte(tokenResp.RefreshToken))
	if err != nil {
		return "", UserProfile{}, fmt.Errorf("encrypt refresh token: %w", err)
	}

	profile := SanitizeUserProfile(tokenResp.User, provider, m.allowHTTPAvatar)
	rec := SessionRecord{
		IDHash:           sidHash,
		UserID:           profile.ID,
		Email:            profile.Email,
		DisplayName:      profile.DisplayName,
		AvatarURL:        profile.AvatarURL,
		Provider:         profile.Provider,
		AccessTokenEnc:   accessEnc,
		RefreshTokenEnc:  refreshEnc,
		AccessExpiresAt:  claims.ExpiresAt,
		SessionTTL:       SessionTTL,
		SessionExpiresAt: m.now().Add(SessionTTL),
	}
	if err := m.store.Insert(ctx, rec); err != nil {
		return "", UserProfile{}, err
	}

	if previousRawSID != "" && previousRawSID != rawSID {
		prevHash := crypto.SHA256Bytes(previousRawSID)
		if _, err := m.store.DeleteReturning(ctx, prevHash); err != nil && !errors.Is(err, ErrNotFound) {
			m.logger.Warn("failed to delete superseded session", "err", err)
		}
	}

	return rawSID, profile, nil
}

func (m *Manager) Resolve(ctx context.Context, rawSID string) (ResolveResult, error) {
	if strings.TrimSpace(rawSID) == "" {
		return ResolveResult{Authenticated: false}, nil
	}
	sidHash := crypto.SHA256Bytes(rawSID)
	sidHex := hex.EncodeToString(sidHash)

	rec, err := m.store.Get(ctx, sidHash)
	if errors.Is(err, ErrNotFound) {
		return ResolveResult{Authenticated: false, ClearCookie: true}, nil
	}
	if err != nil {
		return ResolveResult{}, fmt.Errorf("load session: %w", err)
	}

	if rec.AccessExpiresAt.After(m.now().Add(RefreshSkew)) {
		res, needRefresh, err := m.verifyFastPath(ctx, sidHash, sidHex, rec)
		if err != nil {
			return ResolveResult{}, err
		}
		if !needRefresh {
			return res, nil
		}
	}

	return m.refreshSingleflight(ctx, sidHash, sidHex)
}

func (m *Manager) verifyFastPath(ctx context.Context, sidHash []byte, sidHex string, rec *SessionRecord) (ResolveResult, bool, error) {
	accessBytes, err := m.keys.Decrypt("access", sidHex, rec.AccessTokenEnc)
	if err != nil {
		m.logger.Warn("failed to decrypt access token, revoking session", "err", err)
		m.bestEffortDelete(sidHash)
		return ResolveResult{Authenticated: false, ClearCookie: true}, false, nil
	}
	accessToken := string(accessBytes)
	claims, err := m.verifier.Verify(ctx, accessToken)
	if err != nil {
		if errors.Is(err, jwt.ErrTokenExpired) || errors.Is(err, supabase.ErrUnknownKID) {
			return ResolveResult{}, true, nil
		}
		if errors.Is(err, supabase.ErrJWKSUnavailable) {
			m.logger.Error("jwks unavailable during fast path verify, preserving session", "err", err)
			return ResolveResult{}, false, ErrUpstreamUnavailable
		}
		m.logger.Warn("fast path jwt verify failed, revoking session", "err", err)
		m.bestEffortDelete(sidHash)
		return ResolveResult{Authenticated: false, ClearCookie: true}, false, nil
	}
	if claims.Subject != rec.UserID {
		m.logger.Warn("fast path jwt subject mismatch, revoking session")
		m.bestEffortDelete(sidHash)
		return ResolveResult{Authenticated: false, ClearCookie: true}, false, nil
	}

	if m.now().Sub(rec.LastSeenAt) > TouchInterval {
		m.scheduleTouchLastSeen(sidHash)
	}

	user := profileFromRecord(rec)
	return ResolveResult{
		Authenticated: true,
		User:          &user,
		AccessToken:   accessToken,
		SessionIDHash: sidHash,
	}, false, nil
}

func (m *Manager) refreshSingleflight(ctx context.Context, sidHash []byte, sidHex string) (ResolveResult, error) {
	m.bgMu.Lock()
	if m.stopping {
		m.bgMu.Unlock()
		return ResolveResult{}, ErrUpstreamUnavailable
	}
	m.bgWG.Add(1)
	m.bgMu.Unlock()

	baseCtx := context.WithoutCancel(ctx)
	ch := m.sf.DoChan(sidHex, func() (any, error) {
		refreshCtx, cancel := context.WithTimeout(baseCtx, RefreshHTTPTimeout+3*time.Second)
		defer cancel()
		return m.doRefresh(refreshCtx, sidHash, sidHex)
	})
	done := make(chan singleflight.Result, 1)
	go func() {
		defer m.bgWG.Done()
		done <- <-ch
	}()
	select {
	case res := <-done:
		if res.Err != nil {
			return ResolveResult{}, res.Err
		}
		return res.Val.(ResolveResult), nil
	case <-ctx.Done():
		return ResolveResult{}, ctx.Err()
	}
}

func (m *Manager) doRefresh(ctx context.Context, sidHash []byte, sidHex string) (ResolveResult, error) {
	var rec *SessionRecord
	var acquired bool
	var err error

	for attempt := 0; attempt <= len(m.leaseBackoffs); attempt++ {
		rec, acquired, err = m.store.AcquireRefreshLease(ctx, sidHash, RefreshLeaseTTL)
		if errors.Is(err, ErrNotFound) {
			return ResolveResult{Authenticated: false, ClearCookie: true}, nil
		}
		if err != nil {
			return ResolveResult{}, err
		}
		if acquired {
			break
		}
		if attempt == len(m.leaseBackoffs) {
			return ResolveResult{}, ErrUpstreamUnavailable
		}
		select {
		case <-time.After(m.leaseBackoffs[attempt]):
		case <-ctx.Done():
			return ResolveResult{}, ctx.Err()
		}
		fresh, getErr := m.store.Get(ctx, sidHash)
		if errors.Is(getErr, ErrNotFound) {
			return ResolveResult{Authenticated: false, ClearCookie: true}, nil
		}
		if getErr == nil && fresh.AccessExpiresAt.After(m.now().Add(RefreshSkew)) {
			res, needRefresh, verifyErr := m.verifyFastPath(ctx, sidHash, sidHex, fresh)
			if verifyErr != nil {
				return ResolveResult{}, verifyErr
			}
			if !needRefresh {
				if res.Authenticated {
					res.RenewCookie = true
				}
				return res, nil
			}
		}
	}

	if rec.AccessExpiresAt.After(m.now().Add(RefreshSkew)) {
		m.bestEffortReleaseLease(sidHash)
		res, needRefresh, verifyErr := m.verifyFastPath(ctx, sidHash, sidHex, rec)
		if verifyErr != nil {
			return ResolveResult{}, verifyErr
		}
		if !needRefresh {
			if res.Authenticated {
				res.RenewCookie = true
			}
			return res, nil
		}
		rec, acquired, err = m.store.AcquireRefreshLease(ctx, sidHash, RefreshLeaseTTL)
		if errors.Is(err, ErrNotFound) {
			return ResolveResult{Authenticated: false, ClearCookie: true}, nil
		}
		if err != nil || !acquired {
			return ResolveResult{}, ErrUpstreamUnavailable
		}
	}

	refreshBytes, err := m.keys.Decrypt("refresh", sidHex, rec.RefreshTokenEnc)
	if err != nil {
		m.logger.Warn("failed to decrypt refresh token, revoking session", "err", err)
		m.bestEffortDelete(sidHash)
		return ResolveResult{Authenticated: false, ClearCookie: true}, nil
	}

	httpCtx, cancel := context.WithTimeout(ctx, RefreshHTTPTimeout)
	tokenResp, refreshErr := m.authClient.RefreshToken(httpCtx, string(refreshBytes))
	cancel()

	if refreshErr != nil {
		var authErr *supabase.AuthError
		if errors.As(refreshErr, &authErr) && authErr.IsTokenInvalid() {
			m.bestEffortDelete(sidHash)
			return ResolveResult{Authenticated: false, ClearCookie: true}, nil
		}
		m.bestEffortReleaseLease(sidHash)
		m.logger.Error("supabase refresh transient or config error, keeping session", "err", refreshErr)
		return ResolveResult{}, ErrUpstreamUnavailable
	}

	claims, err := m.verifier.Verify(ctx, tokenResp.AccessToken)
	if err != nil || claims.Subject != rec.UserID {
		m.bestEffortReleaseLease(sidHash)
		m.logger.Error("refreshed jwt failed verification", "err", err)
		return ResolveResult{}, ErrUpstreamUnavailable
	}

	newAccessEnc, err := m.keys.Encrypt("access", sidHex, []byte(tokenResp.AccessToken))
	if err != nil {
		m.bestEffortReleaseLease(sidHash)
		return ResolveResult{}, fmt.Errorf("encrypt refreshed access token: %w", err)
	}
	newRefreshEnc, err := m.keys.Encrypt("refresh", sidHex, []byte(tokenResp.RefreshToken))
	if err != nil {
		m.bestEffortReleaseLease(sidHash)
		return ResolveResult{}, fmt.Errorf("encrypt refreshed refresh token: %w", err)
	}

	profile := SanitizeUserProfile(tokenResp.User, rec.Provider, m.allowHTTPAvatar)
	updated, err := m.store.UpdateRefreshed(ctx, sidHash, rec.RefreshTokenEnc, RefreshedUpdate{
		AccessTokenEnc:  newAccessEnc,
		RefreshTokenEnc: newRefreshEnc,
		AccessExpiresAt: claims.ExpiresAt,
		SessionTTL:      SessionTTL,
		Email:           profile.Email,
		DisplayName:     profile.DisplayName,
		AvatarURL:       profile.AvatarURL,
	})
	if err != nil {
		m.bestEffortReleaseLease(sidHash)
		return ResolveResult{}, fmt.Errorf("persist refreshed session: %w", err)
	}
	if !updated {
		return ResolveResult{Authenticated: false, ClearCookie: true}, nil
	}

	return ResolveResult{
		Authenticated: true,
		User:          &profile,
		AccessToken:   tokenResp.AccessToken,
		SessionIDHash: sidHash,
		RenewCookie:   true,
	}, nil
}

func (m *Manager) Revoke(ctx context.Context, rawSID string) error {
	if strings.TrimSpace(rawSID) == "" {
		return nil
	}
	sidHash := crypto.SHA256Bytes(rawSID)
	sidHex := hex.EncodeToString(sidHash)

	deleted, err := m.store.DeleteReturning(ctx, sidHash)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("delete session on logout: %w", err)
	}

	if deleted.AccessExpiresAt.After(m.now()) {
		accessBytes, decErr := m.keys.Decrypt("access", sidHex, deleted.AccessTokenEnc)
		if decErr == nil {
			logoutCtx, cancel := context.WithTimeout(ctx, LogoutHTTPTimeout)
			if err := m.authClient.Logout(logoutCtx, string(accessBytes)); err != nil {
				m.logger.Warn("supabase upstream logout failed", "err", err)
			}
			cancel()
		}
	}
	return nil
}

func (m *Manager) StartGC(ctx context.Context) {
	m.bgMu.Lock()
	if m.stopping {
		m.bgMu.Unlock()
		return
	}
	m.bgWG.Add(1)
	m.bgMu.Unlock()
	go func() {
		defer m.bgWG.Done()
		ticker := time.NewTicker(GCInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				m.runGCOnce(ctx)
			}
		}
	}()
}

func (m *Manager) runGCOnce(ctx context.Context) {
	for {
		batchCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		deleted, err := m.store.DeleteExpiredBatch(batchCtx, GCBatchSize)
		cancel()
		if err != nil {
			m.logger.Warn("expired session gc failed", "err", err)
			return
		}
		if deleted < GCBatchSize {
			return
		}
		if ctx.Err() != nil {
			return
		}
	}
}

func (m *Manager) WaitBackground() {
	m.bgMu.Lock()
	m.stopping = true
	m.bgMu.Unlock()
	m.bgWG.Wait()
}

func (m *Manager) scheduleTouchLastSeen(sidHash []byte) {
	m.bgMu.Lock()
	if m.stopping {
		m.bgMu.Unlock()
		return
	}
	select {
	case m.touchCh <- struct{}{}:
	default:
		m.bgMu.Unlock()
		return
	}
	m.bgWG.Add(1)
	m.bgMu.Unlock()
	copied := append([]byte(nil), sidHash...)
	go func() {
		defer m.bgWG.Done()
		defer func() { <-m.touchCh }()
		touchCtx, cancel := context.WithTimeout(context.Background(), TouchTimeout)
		defer cancel()
		if err := m.store.TouchLastSeen(touchCtx, copied); err != nil {
			m.logger.Debug("touch last_seen_at failed", "err", err)
		}
	}()
}

func (m *Manager) bestEffortDelete(sidHash []byte) {
	delCtx, cancel := context.WithTimeout(context.Background(), TouchTimeout)
	defer cancel()
	if _, err := m.store.DeleteReturning(delCtx, sidHash); err != nil && !errors.Is(err, ErrNotFound) {
		m.logger.Warn("failed to delete invalid session", "err", err)
	}
}

func (m *Manager) bestEffortReleaseLease(sidHash []byte) {
	relCtx, cancel := context.WithTimeout(context.Background(), TouchTimeout)
	defer cancel()
	if err := m.store.ReleaseRefreshLease(relCtx, sidHash); err != nil {
		m.logger.Warn("failed to release refresh lease", "err", err)
	}
}

func profileFromRecord(rec *SessionRecord) UserProfile {
	return UserProfile{
		ID:          rec.UserID,
		Email:       rec.Email,
		DisplayName: rec.DisplayName,
		AvatarURL:   rec.AvatarURL,
		Provider:    rec.Provider,
	}
}

func trimToPtr(s string) *string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func firstTrimmedPtr(values ...string) *string {
	for _, v := range values {
		if ptr := trimToPtr(v); ptr != nil {
			return ptr
		}
	}
	return nil
}

func sanitizeAvatarURL(raw string, allowHTTP bool) *string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > MaxAvatarURLLength {
		return nil
	}
	u, err := url.Parse(trimmed)
	if err != nil || !u.IsAbs() || u.Host == "" || u.User != nil {
		return nil
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && !(allowHTTP && scheme == "http") {
		return nil
	}
	return &trimmed
}

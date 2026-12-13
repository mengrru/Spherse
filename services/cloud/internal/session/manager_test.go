package session

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
	"github.com/mengrru/Spherse/services/cloud/internal/supabase"
)

type memoryStore struct {
	mu      sync.Mutex
	records map[string]*SessionRecord
	leases  map[string]time.Time
}

func newMemoryStore() *memoryStore {
	return &memoryStore{
		records: make(map[string]*SessionRecord),
		leases:  make(map[string]time.Time),
	}
}

func (s *memoryStore) Insert(_ context.Context, rec SessionRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	copied := rec
	s.records[hex.EncodeToString(rec.IDHash)] = &copied
	return nil
}

func (s *memoryStore) Get(_ context.Context, idHash []byte) (*SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.records[hex.EncodeToString(idHash)]
	if !ok || !rec.SessionExpiresAt.After(time.Now()) {
		return nil, ErrNotFound
	}
	copied := *rec
	return &copied, nil
}

func (s *memoryStore) AcquireRefreshLease(_ context.Context, idHash []byte, d time.Duration) (*SessionRecord, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := hex.EncodeToString(idHash)
	rec, ok := s.records[k]
	if !ok || !rec.SessionExpiresAt.After(time.Now()) {
		return nil, false, ErrNotFound
	}
	if until, locked := s.leases[k]; locked && until.After(time.Now()) {
		return nil, false, nil
	}
	s.leases[k] = time.Now().Add(d)
	copied := *rec
	return &copied, true, nil
}

func (s *memoryStore) ReleaseRefreshLease(_ context.Context, idHash []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.leases, hex.EncodeToString(idHash))
	return nil
}

func (s *memoryStore) UpdateRefreshed(_ context.Context, idHash []byte, oldRefreshEnc []byte, u RefreshedUpdate) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := hex.EncodeToString(idHash)
	rec, ok := s.records[k]
	if !ok || !bytes.Equal(rec.RefreshTokenEnc, oldRefreshEnc) {
		return false, nil
	}
	rec.AccessTokenEnc = u.AccessTokenEnc
	rec.RefreshTokenEnc = u.RefreshTokenEnc
	rec.AccessExpiresAt = u.AccessExpiresAt
	ttl := u.SessionTTL
	if ttl <= 0 {
		ttl = SessionTTL
	}
	rec.SessionExpiresAt = time.Now().Add(ttl)
	rec.Email = u.Email
	rec.DisplayName = u.DisplayName
	rec.AvatarURL = u.AvatarURL
	delete(s.leases, k)
	return true, nil
}

func (s *memoryStore) DeleteReturning(_ context.Context, idHash []byte) (*DeletedTokens, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := hex.EncodeToString(idHash)
	rec, ok := s.records[k]
	if !ok {
		return nil, ErrNotFound
	}
	delete(s.records, k)
	delete(s.leases, k)
	return &DeletedTokens{
		AccessTokenEnc:  rec.AccessTokenEnc,
		AccessExpiresAt: rec.AccessExpiresAt,
	}, nil
}

func (s *memoryStore) TouchLastSeen(_ context.Context, idHash []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if rec, ok := s.records[hex.EncodeToString(idHash)]; ok {
		rec.LastSeenAt = time.Now()
	}
	return nil
}

func (s *memoryStore) DeleteExpiredBatch(_ context.Context, _ int) (int64, error) {
	return 0, nil
}

type fakeVerifier struct {
	mu     sync.Mutex
	tokens map[string]*supabase.VerifiedClaims
	err    error
}

func (v *fakeVerifier) Verify(_ context.Context, tok string) (*supabase.VerifiedClaims, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.err != nil {
		return nil, v.err
	}
	c, ok := v.tokens[tok]
	if !ok {
		return nil, errors.New("invalid token")
	}
	return c, nil
}

func (v *fakeVerifier) Ready(_ context.Context) error { return nil }

type fakeAuthClient struct {
	refreshFn func(ctx context.Context, rt string) (*supabase.TokenResponse, error)
	logoutCnt atomic.Int32
}

func (c *fakeAuthClient) RefreshToken(ctx context.Context, rt string) (*supabase.TokenResponse, error) {
	return c.refreshFn(ctx, rt)
}

func (c *fakeAuthClient) Logout(_ context.Context, _ string) error {
	c.logoutCnt.Add(1)
	return nil
}

func testKeyRing(t *testing.T) *crypto.KeyRing {
	t.Helper()
	ring, err := crypto.ParseKeyRing("v1:" + base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{4}, 32)))
	if err != nil {
		t.Fatalf("parse key ring: %v", err)
	}
	return ring
}

func TestSingleflightConcurrentRefreshAndCancelIsolation(t *testing.T) {
	store := newMemoryStore()
	verifier := &fakeVerifier{
		tokens: map[string]*supabase.VerifiedClaims{
			"at-old": {Subject: "u-1", ExpiresAt: time.Now().Add(10 * time.Second)},
			"at-new": {Subject: "u-1", ExpiresAt: time.Now().Add(1 * time.Hour)},
		},
	}
	var calls atomic.Int32
	gate := make(chan struct{})
	client := &fakeAuthClient{
		refreshFn: func(ctx context.Context, rt string) (*supabase.TokenResponse, error) {
			calls.Add(1)
			<-gate
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return &supabase.TokenResponse{
				AccessToken:  "at-new",
				RefreshToken: "rt-new",
				User:         supabase.User{ID: "u-1", Email: "u@example.com"},
			}, nil
		},
	}

	mgr := NewManager(ManagerOptions{
		Store:      store,
		KeyRing:    testKeyRing(t),
		AuthClient: client,
		Verifier:   verifier,
	})

	sid, _, err := mgr.Create(context.Background(), &supabase.TokenResponse{
		AccessToken:  "at-old",
		RefreshToken: "rt-old",
		User:         supabase.User{ID: "u-1"},
	}, "github", "")
	if err != nil {
		t.Fatalf("create session: %v", err)
	}

	ctx1, cancel1 := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	var err1, err2 error
	var res2 ResolveResult

	wg.Add(2)
	go func() {
		defer wg.Done()
		_, err1 = mgr.Resolve(ctx1, sid)
	}()
	go func() {
		defer wg.Done()
		time.Sleep(20 * time.Millisecond)
		res2, err2 = mgr.Resolve(context.Background(), sid)
	}()

	time.Sleep(50 * time.Millisecond)
	cancel1()
	close(gate)
	wg.Wait()

	if !errors.Is(err1, context.Canceled) {
		t.Fatalf("expected req1 canceled, got %v", err1)
	}
	if err2 != nil || !res2.Authenticated || !res2.RenewCookie || res2.AccessToken != "at-new" {
		t.Fatalf("expected req2 to succeed despite req1 cancel, got res=%+v err=%v", res2, err2)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected exactly 1 refresh call, got %d", calls.Load())
	}
}

func TestRefreshErrorClassificationAndConcurrentLogoutNoResurrection(t *testing.T) {
	store := newMemoryStore()
	verifier := &fakeVerifier{
		tokens: map[string]*supabase.VerifiedClaims{
			"at-exp": {Subject: "u-1", ExpiresAt: time.Now().Add(10 * time.Second)},
			"at-new": {Subject: "u-1", ExpiresAt: time.Now().Add(1 * time.Hour)},
		},
	}

	var mode atomic.Int32
	client := &fakeAuthClient{
		refreshFn: func(_ context.Context, _ string) (*supabase.TokenResponse, error) {
			switch mode.Load() {
			case 0:
				return nil, &supabase.AuthError{StatusCode: http.StatusUnauthorized, ErrorCode: "", Message: "Invalid API key"}
			case 1:
				return nil, &supabase.AuthError{StatusCode: http.StatusBadRequest, ErrorCode: "refresh_token_already_used", Message: "reused"}
			default:
				return &supabase.TokenResponse{
					AccessToken:  "at-new",
					RefreshToken: "rt-new",
					User:         supabase.User{ID: "u-1"},
				}, nil
			}
		},
	}

	mgr := NewManager(ManagerOptions{
		Store:      store,
		KeyRing:    testKeyRing(t),
		AuthClient: client,
		Verifier:   verifier,
	})

	sid, _, err := mgr.Create(context.Background(), &supabase.TokenResponse{
		AccessToken:  "at-exp",
		RefreshToken: "rt-1",
		User:         supabase.User{ID: "u-1"},
	}, "github", "")
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	mode.Store(0)
	if _, err := mgr.Resolve(context.Background(), sid); !errors.Is(err, ErrUpstreamUnavailable) {
		t.Fatalf("expected ErrUpstreamUnavailable on invalid apikey, got %v", err)
	}
	if _, err := store.Get(context.Background(), crypto.SHA256Bytes(sid)); err != nil {
		t.Fatalf("session must be preserved on non-token-invalid 401: %v", err)
	}

	mode.Store(1)
	res, err := mgr.Resolve(context.Background(), sid)
	if err != nil || res.Authenticated || !res.ClearCookie {
		t.Fatalf("expected invalid refresh token to sign out & clear cookie, got res=%+v err=%v", res, err)
	}
	if _, err := store.Get(context.Background(), crypto.SHA256Bytes(sid)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected session deleted, got %v", err)
	}

	sid2, _, _ := mgr.Create(context.Background(), &supabase.TokenResponse{
		AccessToken:  "at-exp",
		RefreshToken: "rt-2",
		User:         supabase.User{ID: "u-1"},
	}, "github", "")

	logoutStarted := make(chan struct{})
	logoutDone := make(chan struct{})
	client.refreshFn = func(_ context.Context, _ string) (*supabase.TokenResponse, error) {
		close(logoutStarted)
		<-logoutDone
		return &supabase.TokenResponse{
			AccessToken:  "at-new",
			RefreshToken: "rt-3",
			User:         supabase.User{ID: "u-1"},
		}, nil
	}
	go func() {
		<-logoutStarted
		_ = mgr.Revoke(context.Background(), sid2)
		close(logoutDone)
	}()

	res2, err := mgr.Resolve(context.Background(), sid2)
	if err != nil || res2.Authenticated || !res2.ClearCookie {
		t.Fatalf("concurrent logout must not resurrect session, got res=%+v err=%v", res2, err)
	}
}

func TestUserProfileJSONIncludesExplicitNulls(t *testing.T) {
	profile := SanitizeUserProfile(supabase.User{
		ID:           "user-1",
		Email:        "   ",
		UserMetadata: supabase.UserMetadata{AvatarURL: "javascript:alert(1)"},
	}, "github", false)

	raw, err := json.Marshal(profile)
	if err != nil {
		t.Fatalf("marshal profile: %v", err)
	}
	want := `{"id":"user-1","email":null,"displayName":null,"avatarUrl":null,"provider":"github"}`
	if string(raw) != want {
		t.Fatalf("expected %s, got %s", want, string(raw))
	}
}

func TestRevokeSkipsUpstreamLogoutWhenAccessTokenExpired(t *testing.T) {
	store := newMemoryStore()
	verifier := &fakeVerifier{
		tokens: map[string]*supabase.VerifiedClaims{
			"at-old": {Subject: "u-1", ExpiresAt: time.Now().Add(-5 * time.Minute)},
		},
	}
	client := &fakeAuthClient{}
	mgr := NewManager(ManagerOptions{
		Store:      store,
		KeyRing:    testKeyRing(t),
		AuthClient: client,
		Verifier:   verifier,
	})
	sid, _, err := mgr.Create(context.Background(), &supabase.TokenResponse{
		AccessToken:  "at-old",
		RefreshToken: "rt-old",
		User:         supabase.User{ID: "u-1"},
	}, "github", "")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := mgr.Revoke(context.Background(), sid); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	if client.logoutCnt.Load() != 0 {
		t.Fatalf("expected expired access token to skip upstream logout, got %d calls", client.logoutCnt.Load())
	}
}

func TestFastPathPreservesSessionOnJWKSUnavailable(t *testing.T) {
	store := newMemoryStore()
	verifier := &fakeVerifier{
		tokens: map[string]*supabase.VerifiedClaims{
			"at-valid": {Subject: "u-1", ExpiresAt: time.Now().Add(30 * time.Minute)},
		},
	}
	mgr := NewManager(ManagerOptions{
		Store:      store,
		KeyRing:    testKeyRing(t),
		AuthClient: &fakeAuthClient{},
		Verifier:   verifier,
	})
	sid, _, err := mgr.Create(context.Background(), &supabase.TokenResponse{
		AccessToken:  "at-valid",
		RefreshToken: "rt-valid",
		User:         supabase.User{ID: "u-1"},
	}, "github", "")
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	verifier.mu.Lock()
	verifier.err = supabase.ErrJWKSUnavailable
	verifier.mu.Unlock()

	_, err = mgr.Resolve(context.Background(), sid)
	if !errors.Is(err, ErrUpstreamUnavailable) {
		t.Fatalf("expected ErrUpstreamUnavailable, got %v", err)
	}
	if _, err := store.Get(context.Background(), crypto.SHA256Bytes(sid)); err != nil {
		t.Fatalf("session must NOT be deleted when JWKS is unavailable: %v", err)
	}
}

func TestFastPathRefreshesOnUnknownRetiredKID(t *testing.T) {
	store := newMemoryStore()
	verifier := &fakeVerifier{
		tokens: map[string]*supabase.VerifiedClaims{
			"at-old-kid": {Subject: "u-1", ExpiresAt: time.Now().Add(30 * time.Minute)},
			"at-new-kid": {Subject: "u-1", ExpiresAt: time.Now().Add(60 * time.Minute)},
		},
	}
	client := &fakeAuthClient{
		refreshFn: func(_ context.Context, rt string) (*supabase.TokenResponse, error) {
			verifier.mu.Lock()
			verifier.err = nil
			verifier.mu.Unlock()
			return &supabase.TokenResponse{
				AccessToken:  "at-new-kid",
				RefreshToken: "rt-new",
				User:         supabase.User{ID: "u-1"},
			}, nil
		},
	}
	mgr := NewManager(ManagerOptions{
		Store:      store,
		KeyRing:    testKeyRing(t),
		AuthClient: client,
		Verifier:   verifier,
	})
	sid, _, err := mgr.Create(context.Background(), &supabase.TokenResponse{
		AccessToken:  "at-old-kid",
		RefreshToken: "rt-old",
		User:         supabase.User{ID: "u-1"},
	}, "github", "")
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	verifier.mu.Lock()
	verifier.err = supabase.ErrUnknownKID
	verifier.mu.Unlock()

	res, err := mgr.Resolve(context.Background(), sid)
	if err != nil {
		t.Fatalf("expected retired kid to trigger refresh, got err=%v", err)
	}
	if !res.Authenticated || res.AccessToken != "at-new-kid" || !res.RenewCookie {
		t.Fatalf("unexpected resolve result after retired kid refresh: %+v", res)
	}
	mgr.WaitBackground()
}

package httpapi

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/config"
	"github.com/mengrru/Spherse/services/cloud/internal/credits"
	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
	"github.com/mengrru/Spherse/services/cloud/internal/llm"
	"github.com/mengrru/Spherse/services/cloud/internal/session"
	"github.com/mengrru/Spherse/services/cloud/internal/supabase"
)

type fakeNetTimeoutError struct{}

func (fakeNetTimeoutError) Error() string   { return "i/o timeout" }
func (fakeNetTimeoutError) Timeout() bool   { return true }
func (fakeNetTimeoutError) Temporary() bool { return true }

type stubUpstream struct {
	exchangeFn func(ctx context.Context, code, verifier string) (*supabase.TokenResponse, error)
}

func (s *stubUpstream) AuthorizeURL(provider, redirectTo, challenge string) string {
	q := url.Values{}
	q.Set("provider", provider)
	q.Set("redirect_to", redirectTo)
	q.Set("code_challenge", challenge)
	q.Set("code_challenge_method", "s256")
	return "https://xgqluspkzcacfaazuynl.supabase.co/auth/v1/authorize?" + q.Encode()
}

func (s *stubUpstream) ExchangePKCE(ctx context.Context, code, verifier string) (*supabase.TokenResponse, error) {
	return s.exchangeFn(ctx, code, verifier)
}

type stubSessions struct {
	createFn  func(ctx context.Context, resp *supabase.TokenResponse, provider, prevSID string) (string, session.UserProfile, error)
	resolveFn func(ctx context.Context, rawSID string) (session.ResolveResult, error)
	revokeFn  func(ctx context.Context, rawSID string) error
}

func (s *stubSessions) Create(ctx context.Context, resp *supabase.TokenResponse, provider, prevSID string) (string, session.UserProfile, error) {
	return s.createFn(ctx, resp, provider, prevSID)
}

func (s *stubSessions) Resolve(ctx context.Context, rawSID string) (session.ResolveResult, error) {
	return s.resolveFn(ctx, rawSID)
}

func (s *stubSessions) Revoke(ctx context.Context, rawSID string) error {
	if s.revokeFn == nil {
		return nil
	}
	return s.revokeFn(ctx, rawSID)
}

type stubCreditsReader struct {
	balance    credits.Balance
	err        error
	grantCalls int
}

func (s *stubCreditsReader) GetBalance(_ context.Context, _ string) (credits.Balance, error) {
	return s.balance, s.err
}

func (s *stubCreditsReader) EnsureGrant(_ context.Context, _ string) (credits.Balance, error) {
	s.grantCalls++
	return s.balance, s.err
}

type stubLLMProxy struct {
	fn func(w http.ResponseWriter, r *http.Request, userID string, sidHash []byte)
}

func (s *stubLLMProxy) ServeChatCompletions(w http.ResponseWriter, r *http.Request, userID string, sidHash []byte) {
	s.fn(w, r, userID, sidHash)
}

func testConfig(t *testing.T) *config.Config {
	t.Helper()
	key := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{5}, 32))
	env := map[string]string{
		"CLOUD_ENV":                "dev",
		"PUBLIC_BASE_URL":          "https://api-dev.spherse.mengru.work",
		"SUPABASE_URL":             "https://xgqluspkzcacfaazuynl.supabase.co",
		"SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test",
		"DATABASE_URL":             "postgres://u:p@localhost:6543/postgres",
		"SESSION_ENC_KEYS":         "v1:" + key,
		"ALLOWED_ORIGINS":          "https://spherse.mengru.work",
		"ALLOWED_RETURN_PREFIXES":  "https://spherse.mengru.work/dev/browser/",
	}
	cfg, err := config.Load(func(k string) string { return env[k] })
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	return cfg
}

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func findCookie(cookies []*http.Cookie, name string) *http.Cookie {
	for _, c := range cookies {
		if c.Name == name {
			return c
		}
	}
	return nil
}

func TestCORSAndCSRFOrdering(t *testing.T) {
	cfg := testConfig(t)
	h := NewAuthHandlers(cfg, &stubUpstream{}, &stubSessions{}, discardLogger())
	router := NewRouter(RouterOptions{Config: cfg, Auth: h, Logger: discardLogger()})

	preflight := httptest.NewRequest(http.MethodOptions, "/v1/auth/logout", nil)
	preflight.Header.Set("Origin", "https://spherse.mengru.work")
	preflight.Header.Set("Access-Control-Request-Method", "POST")
	preflight.Header.Set("Access-Control-Request-Headers", "Authorization, Content-Type, X-Spherse-Client")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, preflight)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected OPTIONS 204, got %d", rec.Code)
	}
	if rec.Header().Get("Access-Control-Allow-Origin") != "https://spherse.mengru.work" {
		t.Fatalf("unexpected ACAO: %q", rec.Header().Get("Access-Control-Allow-Origin"))
	}
	if !strings.Contains(rec.Header().Get("Access-Control-Allow-Headers"), "Authorization") {
		t.Fatalf("expected Authorization in ACAH: %q", rec.Header().Get("Access-Control-Allow-Headers"))
	}
	if rec.Header().Get("Content-Security-Policy") != "frame-ancestors 'none'" {
		t.Fatalf("missing frame-ancestors CSP: %q", rec.Header().Get("Content-Security-Policy"))
	}

	noHeader := httptest.NewRequest(http.MethodPost, "/v1/auth/logout", nil)
	noHeader.Header.Set("Origin", "https://spherse.mengru.work")
	rec2 := httptest.NewRecorder()
	router.ServeHTTP(rec2, noHeader)
	if rec2.Code != http.StatusForbidden {
		t.Fatalf("expected missing CSRF header to return 403, got %d", rec2.Code)
	}

	badOrigin := httptest.NewRequest(http.MethodPost, "/v1/auth/logout", nil)
	badOrigin.Header.Set("Origin", "https://evil.example")
	badOrigin.Header.Set("X-Spherse-Client", "browser")
	rec3 := httptest.NewRecorder()
	router.ServeHTTP(rec3, badOrigin)
	if rec3.Code != http.StatusForbidden {
		t.Fatalf("expected disallowed origin to return 403, got %d", rec3.Code)
	}

	validLogout := httptest.NewRequest(http.MethodPost, "/v1/auth/logout", nil)
	validLogout.Header.Set("Origin", "https://spherse.mengru.work")
	validLogout.Header.Set("X-Spherse-Client", "browser")
	rec4 := httptest.NewRecorder()
	router.ServeHTTP(rec4, validLogout)
	if rec4.Code != http.StatusNoContent {
		t.Fatalf("expected valid logout 204, got %d", rec4.Code)
	}
}

func TestLoginAndCallbackFlowAndDownstreamFailureRedirect(t *testing.T) {
	cfg := testConfig(t)
	var exchangeErr error
	up := &stubUpstream{
		exchangeFn: func(_ context.Context, code, verifier string) (*supabase.TokenResponse, error) {
			if exchangeErr != nil {
				return nil, exchangeErr
			}
			if code != "code-ok" || verifier == "" {
				return nil, errors.New("bad code")
			}
			return &supabase.TokenResponse{
				AccessToken:  "at",
				RefreshToken: "rt",
				User:         supabase.User{ID: "u-1"},
			}, nil
		},
	}
	sess := &stubSessions{
		createFn: func(_ context.Context, _ *supabase.TokenResponse, provider, _ string) (string, session.UserProfile, error) {
			return "raw-sid-123", session.UserProfile{ID: "u-1", Provider: provider}, nil
		},
	}
	granter := &stubCreditsReader{}
	h := NewAuthHandlers(cfg, up, sess, discardLogger()).WithCreditsGranter(granter)
	router := NewRouter(RouterOptions{Config: cfg, Auth: h, Logger: discardLogger()})

	loginReq := httptest.NewRequest(
		http.MethodGet,
		"/v1/auth/login?provider=github&return_to="+url.QueryEscape("https://spherse.mengru.work/dev/browser/#/project/p1"),
		nil,
	)
	loginRec := httptest.NewRecorder()
	router.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusFound {
		t.Fatalf("expected 302 login, got %d", loginRec.Code)
	}
	if loginRec.Header().Get("Cache-Control") != "no-store" || loginRec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing security headers on login: %v", loginRec.Header())
	}
	txCookie := findCookie(loginRec.Result().Cookies(), hostOAuthTxCookieName)
	if txCookie == nil || !txCookie.HttpOnly || !txCookie.Secure || txCookie.Path != "/" || txCookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("unexpected oauth tx cookie: %+v", txCookie)
	}

	cbReq := httptest.NewRequest(http.MethodGet, "/v1/auth/callback?code=code-ok", nil)
	cbReq.AddCookie(txCookie)
	cbRec := httptest.NewRecorder()
	router.ServeHTTP(cbRec, cbReq)
	if cbRec.Code != http.StatusFound {
		t.Fatalf("expected 302 callback, got %d", cbRec.Code)
	}
	if granter.grantCalls != 1 {
		t.Fatalf("expected best-effort signup grant on callback, got %d", granter.grantCalls)
	}
	wantLoc := "https://spherse.mengru.work/dev/browser/?auth=signed_in#/project/p1"
	if cbRec.Header().Get("Location") != wantLoc {
		t.Fatalf("expected redirect %q, got %q", wantLoc, cbRec.Header().Get("Location"))
	}
	clearedTx := findCookie(cbRec.Result().Cookies(), hostOAuthTxCookieName)
	if clearedTx == nil || clearedTx.MaxAge >= 0 || clearedTx.Path != "/" {
		t.Fatalf("oauth tx cookie must be cleared with exact path: %+v", clearedTx)
	}
	sidCookie := findCookie(cbRec.Result().Cookies(), hostSessionCookieName)
	if sidCookie == nil || sidCookie.Value != "raw-sid-123" || !sidCookie.HttpOnly || !sidCookie.Secure || sidCookie.Domain != "" {
		t.Fatalf("unexpected session cookie: %+v", sidCookie)
	}

	cancelReq := httptest.NewRequest(http.MethodGet, "/v1/auth/callback?error=access_denied", nil)
	cancelReq.AddCookie(txCookie)
	cancelRec := httptest.NewRecorder()
	router.ServeHTTP(cancelRec, cancelReq)
	if got := cancelRec.Header().Get("Location"); got != "https://spherse.mengru.work/dev/browser/?auth_error=cancelled#/project/p1" {
		t.Fatalf("unexpected cancel redirect: %q", got)
	}

	exchangeErr = errors.New("supabase down")
	failReq := httptest.NewRequest(http.MethodGet, "/v1/auth/callback?code=code-ok", nil)
	failReq.AddCookie(txCookie)
	failRec := httptest.NewRecorder()
	router.ServeHTTP(failRec, failReq)
	if got := failRec.Header().Get("Location"); got != "https://spherse.mengru.work/dev/browser/?auth_error=oauth_failed#/project/p1" {
		t.Fatalf("downstream failure must redirect to return_to with oauth_failed, got %q", got)
	}

	exchangeErr = fmt.Errorf("call supabase token endpoint: %w", context.DeadlineExceeded)
	timeoutReq := httptest.NewRequest(http.MethodGet, "/v1/auth/callback?code=code-ok", nil)
	timeoutReq.AddCookie(txCookie)
	timeoutRec := httptest.NewRecorder()
	router.ServeHTTP(timeoutRec, timeoutReq)
	if got := timeoutRec.Header().Get("Location"); got != "https://spherse.mengru.work/dev/browser/?auth_error=upstream_timeout#/project/p1" {
		t.Fatalf("exchange deadline exceeded must redirect with upstream_timeout, got %q", got)
	}

	exchangeErr = fakeNetTimeoutError{}
	netTimeoutReq := httptest.NewRequest(http.MethodGet, "/v1/auth/callback?code=code-ok", nil)
	netTimeoutReq.AddCookie(txCookie)
	netTimeoutRec := httptest.NewRecorder()
	router.ServeHTTP(netTimeoutRec, netTimeoutReq)
	if got := netTimeoutRec.Header().Get("Location"); got != "https://spherse.mengru.work/dev/browser/?auth_error=upstream_timeout#/project/p1" {
		t.Fatalf("net.Error timeout must redirect with upstream_timeout, got %q", got)
	}

	exchangeErr = context.Canceled
	canceledReq := httptest.NewRequest(http.MethodGet, "/v1/auth/callback?code=code-ok", nil)
	canceledReq.AddCookie(txCookie)
	canceledRec := httptest.NewRecorder()
	router.ServeHTTP(canceledRec, canceledReq)
	if got := canceledRec.Header().Get("Location"); got != "https://spherse.mengru.work/dev/browser/?auth_error=oauth_failed#/project/p1" {
		t.Fatalf("context.Canceled must not be classified as upstream_timeout, got %q", got)
	}

	exchangeErr = nil
	origCreate := sess.createFn
	sess.createFn = func(_ context.Context, _ *supabase.TokenResponse, _, _ string) (string, session.UserProfile, error) {
		return "", session.UserProfile{}, fmt.Errorf("verify access token: %w: %w", supabase.ErrJWKSUnavailable, context.DeadlineExceeded)
	}
	jwksTimeoutReq := httptest.NewRequest(http.MethodGet, "/v1/auth/callback?code=code-ok", nil)
	jwksTimeoutReq.AddCookie(txCookie)
	jwksTimeoutRec := httptest.NewRecorder()
	router.ServeHTTP(jwksTimeoutRec, jwksTimeoutReq)
	if got := jwksTimeoutRec.Header().Get("Location"); got != "https://spherse.mengru.work/dev/browser/?auth_error=upstream_timeout#/project/p1" {
		t.Fatalf("session create JWKS timeout must redirect with upstream_timeout, got %q", got)
	}
	sess.createFn = origCreate
}

func TestMeResponseContractAndCookieRenewal(t *testing.T) {
	cfg := testConfig(t)
	sess := &stubSessions{
		resolveFn: func(_ context.Context, rawSID string) (session.ResolveResult, error) {
			switch rawSID {
			case "valid-renew":
				return session.ResolveResult{
					Authenticated: true,
					User: &session.UserProfile{
						ID:          "u-1",
						Email:       nil,
						DisplayName: nil,
						AvatarURL:   nil,
						Provider:    "github",
					},
					RenewCookie: true,
				}, nil
			case "upstream-down":
				return session.ResolveResult{}, session.ErrUpstreamUnavailable
			default:
				return session.ResolveResult{Authenticated: false}, nil
			}
		},
	}
	h := NewAuthHandlers(cfg, &stubUpstream{}, sess, discardLogger())
	router := NewRouter(RouterOptions{Config: cfg, Auth: h, Logger: discardLogger()})

	req := httptest.NewRequest(http.MethodGet, "/v1/auth/me", nil)
	req.AddCookie(&http.Cookie{Name: hostSessionCookieName, Value: "valid-renew"})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	body := strings.TrimSpace(rec.Body.String())
	want := `{"authenticated":true,"user":{"id":"u-1","email":null,"displayName":null,"avatarUrl":null,"provider":"github"}}`
	if body != want {
		t.Fatalf("expected %s, got %s", want, body)
	}
	if renewed := findCookie(rec.Result().Cookies(), hostSessionCookieName); renewed == nil || renewed.Value != "valid-renew" {
		t.Fatalf("expected renewed session cookie, got %+v", renewed)
	}

	req503 := httptest.NewRequest(http.MethodGet, "/v1/auth/me", nil)
	req503.AddCookie(&http.Cookie{Name: hostSessionCookieName, Value: "upstream-down"})
	rec503 := httptest.NewRecorder()
	router.ServeHTTP(rec503, req503)
	if rec503.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d", rec503.Code)
	}
	var errBody apiErrorBody
	if err := json.Unmarshal(rec503.Body.Bytes(), &errBody); err != nil || errBody.Error.Code != "auth_upstream_unavailable" {
		t.Fatalf("unexpected 503 body: %s", rec503.Body.String())
	}
}

func TestRequireAuthMiddleware(t *testing.T) {
	cfg := testConfig(t)
	sess := &stubSessions{
		resolveFn: func(_ context.Context, rawSID string) (session.ResolveResult, error) {
			switch rawSID {
			case "ok-sid":
				return session.ResolveResult{
					Authenticated: true,
					User:          &session.UserProfile{ID: "u-9", Provider: "github"},
					AccessToken:   "jwt-9",
					SessionIDHash: bytes.Repeat([]byte{1}, 32),
					RenewCookie:   true,
				}, nil
			case "stale-sid":
				return session.ResolveResult{Authenticated: false, ClearCookie: true}, nil
			case "down-sid":
				return session.ResolveResult{}, session.ErrUpstreamUnavailable
			default:
				return session.ResolveResult{Authenticated: false}, nil
			}
		},
	}
	h := NewAuthHandlers(cfg, &stubUpstream{}, sess, discardLogger())
	var gotIdentity AuthIdentity
	protected := h.RequireAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, ok := IdentityFromContext(r.Context())
		if !ok {
			t.Fatal("expected identity in context")
		}
		gotIdentity = id
		w.WriteHeader(http.StatusOK)
	}))

	req401 := httptest.NewRequest(http.MethodGet, "/v1/sync/ping", nil)
	req401.AddCookie(&http.Cookie{Name: hostSessionCookieName, Value: "stale-sid"})
	rec401 := httptest.NewRecorder()
	protected.ServeHTTP(rec401, req401)
	if rec401.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", rec401.Code)
	}
	if cleared := findCookie(rec401.Result().Cookies(), hostSessionCookieName); cleared == nil || cleared.MaxAge >= 0 {
		t.Fatalf("expected cleared cookie on stale session, got %+v", cleared)
	}

	req503 := httptest.NewRequest(http.MethodGet, "/v1/sync/ping", nil)
	req503.AddCookie(&http.Cookie{Name: hostSessionCookieName, Value: "down-sid"})
	rec503 := httptest.NewRecorder()
	protected.ServeHTTP(rec503, req503)
	if rec503.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d", rec503.Code)
	}

	req200 := httptest.NewRequest(http.MethodGet, "/v1/sync/ping", nil)
	req200.AddCookie(&http.Cookie{Name: hostSessionCookieName, Value: "ok-sid"})
	rec200 := httptest.NewRecorder()
	protected.ServeHTTP(rec200, req200)
	if rec200.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec200.Code)
	}
	if gotIdentity.User.ID != "u-9" || gotIdentity.AccessToken != "jwt-9" || len(gotIdentity.SessionIDHash) != 32 {
		t.Fatalf("unexpected identity: %+v", gotIdentity)
	}
	if renewed := findCookie(rec200.Result().Cookies(), hostSessionCookieName); renewed == nil || renewed.Value != "ok-sid" {
		t.Fatalf("expected renewed cookie, got %+v", renewed)
	}
}

func TestLLMTokenCreditsAndBearerProxyEndpoints(t *testing.T) {
	cfg := testConfig(t)
	sidHash := crypto.SHA256Bytes("ok-sid")
	sess := &stubSessions{
		resolveFn: func(_ context.Context, rawSID string) (session.ResolveResult, error) {
			if rawSID == "ok-sid" {
				return session.ResolveResult{
					Authenticated: true,
					User:          &session.UserProfile{ID: "u-42", Provider: "github"},
					SessionIDHash: sidHash,
				}, nil
			}
			return session.ResolveResult{Authenticated: false}, nil
		},
	}
	credReader := &stubCreditsReader{
		balance: credits.Balance{
			BalanceMicro:      98_500_000,
			ReservedMicro:     0,
			InitialGrantMicro: 100_000_000,
			Scale:             1_000_000,
			Currency:          "credits",
		},
	}
	var gotProxyUser string
	var gotProxySID []byte
	llmHandler := NewLLMHandlers(&stubLLMProxy{
		fn: func(w http.ResponseWriter, r *http.Request, userID string, sid []byte) {
			gotProxyUser = userID
			gotProxySID = sid
			rc := http.NewResponseController(w)
			if err := rc.Flush(); err != nil {
				t.Errorf("ResponseController.Flush failed (Unwrap broken): %v", err)
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		},
	})

	tokens := crypto.NewLLMTokenManager(cfg.KeyRing, 5*time.Minute)
	authH := NewAuthHandlers(cfg, &stubUpstream{}, sess, discardLogger()).
		WithCreditsGranter(credReader).
		WithLLMTokenManager(tokens)
	router := NewRouter(RouterOptions{
		Config:    cfg,
		Auth:      authH,
		Credits:   NewCreditsHandlers(credReader, discardLogger()),
		LLM:       llmHandler,
		LLMTokens: tokens,
		Logger:    discardLogger(),
	})

	balReq := httptest.NewRequest(http.MethodGet, "/v1/credits/balance", nil)
	balReq.AddCookie(&http.Cookie{Name: hostSessionCookieName, Value: "ok-sid"})
	balRec := httptest.NewRecorder()
	router.ServeHTTP(balRec, balReq)
	if balRec.Code != http.StatusOK {
		t.Fatalf("expected 200 balance, got %d %s", balRec.Code, balRec.Body.String())
	}
	if balRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("balance must set Cache-Control: no-store, got %q", balRec.Header().Get("Cache-Control"))
	}
	var bal credits.Balance
	if err := json.Unmarshal(balRec.Body.Bytes(), &bal); err != nil || bal.BalanceMicro != 98_500_000 {
		t.Fatalf("unexpected balance response: %s", balRec.Body.String())
	}

	tokReq := httptest.NewRequest(http.MethodPost, "/v1/auth/llm-token", nil)
	tokReq.Header.Set("Origin", "https://spherse.mengru.work")
	tokReq.Header.Set("X-Spherse-Client", "browser")
	tokReq.AddCookie(&http.Cookie{Name: hostSessionCookieName, Value: "ok-sid"})
	tokRec := httptest.NewRecorder()
	router.ServeHTTP(tokRec, tokReq)
	if tokRec.Code != http.StatusOK {
		t.Fatalf("expected 200 llm-token, got %d %s", tokRec.Code, tokRec.Body.String())
	}
	var tokResp llmTokenResponse
	if err := json.Unmarshal(tokRec.Body.Bytes(), &tokResp); err != nil || tokResp.Token == "" {
		t.Fatalf("unexpected llm-token response: %s", tokRec.Body.String())
	}

	unauthLLM := httptest.NewRequest(http.MethodPost, "/v1/llm/chat/completions", strings.NewReader(`{}`))
	unauthRec := httptest.NewRecorder()
	router.ServeHTTP(unauthRec, unauthLLM)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without bearer token, got %d", unauthRec.Code)
	}

	llmReq := httptest.NewRequest(http.MethodPost, "/v1/llm/chat/completions", strings.NewReader(`{"model":"deepseek-flash","messages":[{"role":"user","content":"hi"}]}`))
	llmReq.Header.Set("Authorization", "Bearer "+tokResp.Token)
	llmRec := httptest.NewRecorder()
	router.ServeHTTP(llmRec, llmReq)
	if llmRec.Code != http.StatusOK {
		t.Fatalf("expected 200 llm proxy, got %d %s", llmRec.Code, llmRec.Body.String())
	}
	if gotProxyUser != "u-42" || !bytes.Equal(gotProxySID, sidHash) {
		t.Fatalf("unexpected proxy identity: user=%q sidMatch=%v", gotProxyUser, bytes.Equal(gotProxySID, sidHash))
	}
}

func TestPanicRecoveryAndMaxBytes(t *testing.T) {
	cfg := testConfig(t)
	h := NewAuthHandlers(cfg, &stubUpstream{}, &stubSessions{}, discardLogger())
	tokens := crypto.NewLLMTokenManager(cfg.KeyRing, 5*time.Minute)
	tok, _, _ := tokens.Issue("u-1", crypto.SHA256Bytes("sid"))

	llmPanic := NewLLMHandlers(&stubLLMProxy{
		fn: func(w http.ResponseWriter, r *http.Request, _ string, _ []byte) {
			if r.Header.Get("X-Trigger-Panic") == "1" {
				panic("boom")
			}
			_, err := io.ReadAll(r.Body)
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				writeError(w, http.StatusRequestEntityTooLarge, "request_too_large", "too large")
				return
			}
			w.WriteHeader(http.StatusOK)
		},
	})
	router := NewRouter(RouterOptions{
		Config:    cfg,
		Auth:      h,
		LLM:       llmPanic,
		LLMTokens: tokens,
		Logger:    discardLogger(),
	})

	panicReq := httptest.NewRequest(http.MethodPost, "/v1/llm/chat/completions", strings.NewReader(`{}`))
	panicReq.Header.Set("Authorization", "Bearer "+tok)
	panicReq.Header.Set("Origin", "https://spherse.mengru.work")
	panicReq.Header.Set("X-Trigger-Panic", "1")
	panicRec := httptest.NewRecorder()
	router.ServeHTTP(panicRec, panicReq)
	if panicRec.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 on panic, got %d", panicRec.Code)
	}
	if panicRec.Header().Get("X-Request-Id") == "" || panicRec.Header().Get("Access-Control-Allow-Origin") != "https://spherse.mengru.work" {
		t.Fatalf("panic recovery must preserve request id and CORS headers: %v", panicRec.Header())
	}

	tooBig := bytes.Repeat([]byte("a"), llm.MaxRequestBodyBytes+10)
	bigReq := httptest.NewRequest(http.MethodPost, "/v1/llm/chat/completions", bytes.NewReader(tooBig))
	bigReq.Header.Set("Authorization", "Bearer "+tok)
	bigRec := httptest.NewRecorder()
	router.ServeHTTP(bigRec, bigReq)
	if bigRec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized body, got %d", bigRec.Code)
	}
}

func TestClientIPTrustedProxyAndLRURateLimiterEviction(t *testing.T) {
	cfgNoProxy := testConfig(t)
	req := httptest.NewRequest(http.MethodGet, "/v1/auth/me", nil)
	req.RemoteAddr = "203.0.113.10:54321"
	req.Header.Set("X-Forwarded-For", "198.51.100.1, 198.51.100.2")
	if got := clientIP(req, cfgNoProxy); got != "203.0.113.10" {
		t.Fatalf("untrusted XFF must be ignored, got %q", got)
	}

	key := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{5}, 32))
	env := map[string]string{
		"CLOUD_ENV":                "dev",
		"PUBLIC_BASE_URL":          "https://api-dev.spherse.mengru.work",
		"SUPABASE_URL":             "https://xgqluspkzcacfaazuynl.supabase.co",
		"SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test",
		"DATABASE_URL":             "postgres://u:p@localhost:6543/postgres",
		"SESSION_ENC_KEYS":         "v1:" + key,
		"ALLOWED_ORIGINS":          "https://spherse.mengru.work",
		"ALLOWED_RETURN_PREFIXES":  "https://spherse.mengru.work/dev/browser/",
		"TRUSTED_PROXY_CIDRS":      "127.0.0.1/32,10.0.0.0/8",
	}
	cfgWithProxy, err := config.Load(func(k string) string { return env[k] })
	if err != nil {
		t.Fatalf("load config with trusted proxies: %v", err)
	}
	proxyReq := httptest.NewRequest(http.MethodGet, "/v1/auth/me", nil)
	proxyReq.RemoteAddr = "127.0.0.1:12345"
	proxyReq.Header.Set("X-Forwarded-For", "1.2.3.4, 198.51.100.9, 10.0.0.5")
	if got := clientIP(proxyReq, cfgWithProxy); got != "198.51.100.9" {
		t.Fatalf("expected rightmost untrusted IP 198.51.100.9, got %q", got)
	}

	limiter := newIPRateLimiter(10, 1)
	limiter.maxEntries = 2
	now := time.Date(2026, 12, 13, 10, 0, 0, 0, time.UTC)
	if !limiter.allow("1.1.1.1", now) || !limiter.allow("2.2.2.2", now) {
		t.Fatal("first two distinct IPs should be allowed")
	}
	if !limiter.allow("3.3.3.3", now) {
		t.Fatal("third distinct IP should evict LRU entry rather than failing closed")
	}
	if len(limiter.entries) != 2 {
		t.Fatalf("expected bounded LRU size 2, got %d", len(limiter.entries))
	}
	if _, stillHasOldest := limiter.entries["1.1.1.1"]; stillHasOldest {
		t.Fatal("expected least recently used IP 1.1.1.1 to be evicted")
	}
	if limiter.allow("2.2.2.2", now) {
		t.Fatal("burst=1 should deny immediate second request at same synthetic timestamp")
	}
	if !limiter.allow("2.2.2.2", now.Add(time.Second)) {
		t.Fatal("AllowN(now, 1) should refill using synthetic timestamp")
	}
}

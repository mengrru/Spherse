package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/session"
	cloudsync "github.com/mengrru/Spherse/services/cloud/internal/sync"
)

type stubSyncService struct {
	listRes        cloudsync.ListSpacesResult
	listErr        error
	createRes      cloudsync.SpaceSummary
	createErr      error
	getRes         cloudsync.GetSpaceResult
	getErr         error
	deleteErr      error
	changesRes     cloudsync.ChangesResult
	changesErr     error
	uploadRes      cloudsync.PresignUploadResult
	uploadErr      error
	downloadRes    cloudsync.PresignDownloadResult
	downloadErr    error
	commitRes      cloudsync.CommitResult
	commitErr      error
	lastChangesReq struct {
		spaceID string
		since   int64
		limit   int
		cursor  string
	}
}

func (s *stubSyncService) ListSpaces(_ context.Context, _ string) (cloudsync.ListSpacesResult, error) {
	return s.listRes, s.listErr
}
func (s *stubSyncService) CreateSpace(_ context.Context, _, _ string) (cloudsync.SpaceSummary, error) {
	return s.createRes, s.createErr
}
func (s *stubSyncService) GetSpace(_ context.Context, _, _ string) (cloudsync.GetSpaceResult, error) {
	return s.getRes, s.getErr
}
func (s *stubSyncService) DeleteSpace(_ context.Context, _, _ string) error {
	return s.deleteErr
}
func (s *stubSyncService) GetChanges(_ context.Context, _, spaceID string, since int64, limit int, cursor string) (cloudsync.ChangesResult, error) {
	s.lastChangesReq.spaceID = spaceID
	s.lastChangesReq.since = since
	s.lastChangesReq.limit = limit
	s.lastChangesReq.cursor = cursor
	return s.changesRes, s.changesErr
}
func (s *stubSyncService) PresignUpload(_ context.Context, _, _ string, _ []cloudsync.PresignUploadItem) (cloudsync.PresignUploadResult, error) {
	return s.uploadRes, s.uploadErr
}
func (s *stubSyncService) PresignDownload(_ context.Context, _, _ string, _ []string) (cloudsync.PresignDownloadResult, error) {
	return s.downloadRes, s.downloadErr
}
func (s *stubSyncService) Commit(_ context.Context, _, _ string, _ cloudsync.CommitRequest) (cloudsync.CommitResult, error) {
	return s.commitRes, s.commitErr
}

func newSyncTestRouter(t *testing.T, svc SyncService) http.Handler {
	t.Helper()
	cfg := testConfig(t)
	user := &session.UserProfile{ID: "22222222-2222-4222-8222-222222222222", Provider: "github"}
	sess := &stubSessions{
		resolveFn: func(_ context.Context, rawSID string) (session.ResolveResult, error) {
			if rawSID == "valid-sid" {
				return session.ResolveResult{Authenticated: true, User: user}, nil
			}
			return session.ResolveResult{Authenticated: false}, nil
		},
	}
	authHandlers := NewAuthHandlers(cfg, &stubUpstream{}, sess, discardLogger())
	return NewRouter(RouterOptions{
		Config: cfg,
		Auth:   authHandlers,
		Sync:   NewSyncHandlers(svc, discardLogger()),
		Logger: discardLogger(),
	})
}

func authedReq(method, target string, body string) *http.Request {
	var r *http.Request
	if body != "" {
		r = httptest.NewRequest(method, target, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
	} else {
		r = httptest.NewRequest(method, target, nil)
	}
	r.AddCookie(&http.Cookie{Name: "__Host-spherse_sid", Value: "valid-sid"})
	if method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions {
		r.Header.Set("Origin", "https://spherse.mengru.work")
		r.Header.Set("X-Spherse-Client", "browser")
	}
	return r
}

func TestSyncRoutesSecurityHeadersCORSAndEndpoints(t *testing.T) {
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	spaceID := "11111111-1111-4111-8111-111111111111"
	svc := &stubSyncService{
		listRes: cloudsync.ListSpacesResult{
			Spaces: []cloudsync.SpaceSummary{{ID: spaceID, Name: "World", Role: "owner", CreatedAt: now, UpdatedAt: now}},
			Quota:  cloudsync.SyncQuota{MaxUserBytes: 1000, MaxSpaceBytes: 500, MaxFileBytes: 100, MaxSpacesPerUser: 20},
		},
		createRes: cloudsync.SpaceSummary{ID: spaceID, Name: "World", Role: "owner", CreatedAt: now, UpdatedAt: now},
		getRes:    cloudsync.GetSpaceResult{Space: cloudsync.SpaceSummary{ID: spaceID, Name: "World", Role: "owner", CreatedAt: now, UpdatedAt: now}},
		changesRes: cloudsync.ChangesResult{
			HeadRevision: 2,
			Role:         "owner",
			Entries:      []cloudsync.FileEntry{},
		},
		commitRes: cloudsync.CommitResult{Revision: 3, HeadRevision: 3, StorageBytes: 10},
	}
	router := newSyncTestRouter(t, svc)

	preflight := httptest.NewRequest(http.MethodOptions, "/v1/spaces/"+spaceID, nil)
	preflight.Header.Set("Origin", "https://spherse.mengru.work")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, preflight)
	if w.Code != http.StatusNoContent {
		t.Fatalf("expected 204 preflight, got %d", w.Code)
	}
	if !strings.Contains(w.Header().Get("Access-Control-Allow-Methods"), "DELETE") {
		t.Fatalf("expected DELETE in CORS allow methods, got %q", w.Header().Get("Access-Control-Allow-Methods"))
	}

	w = httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/v1/spaces", nil))
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauthenticated, got %d", w.Code)
	}

	w = httptest.NewRecorder()
	router.ServeHTTP(w, authedReq(http.MethodGet, "/v1/spaces", ""))
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 list spaces, got %d body=%s", w.Code, w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing no-store/no-referrer headers on /v1/spaces: cc=%q rp=%q", w.Header().Get("Cache-Control"), w.Header().Get("Referrer-Policy"))
	}

	w = httptest.NewRecorder()
	router.ServeHTTP(w, authedReq(http.MethodPost, "/v1/spaces", `{"name":"World"}`))
	if w.Code != http.StatusCreated {
		t.Fatalf("expected 201 create space, got %d body=%s", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	router.ServeHTTP(w, authedReq(http.MethodGet, "/v1/spaces/"+spaceID+"/changes?since=1&limit=50&cursor=abc", ""))
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 changes, got %d", w.Code)
	}
	if svc.lastChangesReq.since != 1 || svc.lastChangesReq.limit != 50 || svc.lastChangesReq.cursor != "abc" {
		t.Fatalf("unexpected parsed changes query: %+v", svc.lastChangesReq)
	}

	w = httptest.NewRecorder()
	router.ServeHTTP(w, authedReq(http.MethodDelete, "/v1/spaces/"+spaceID, ""))
	if w.Code != http.StatusNoContent {
		t.Fatalf("expected 204 delete space, got %d", w.Code)
	}

	svc.commitErr = &cloudsync.RevisionConflictError{HeadRevision: 7}
	w = httptest.NewRecorder()
	router.ServeHTTP(w, authedReq(http.MethodPost, "/v1/spaces/"+spaceID+"/commits", `{"baseRevision":2,"idempotencyKey":"k","deviceId":"d","ops":[]}`))
	if w.Code != http.StatusConflict {
		t.Fatalf("expected 409 revision conflict, got %d", w.Code)
	}
	var conflictPayload struct {
		Error        apiErrorDetail `json:"error"`
		HeadRevision int64          `json:"headRevision"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &conflictPayload); err != nil {
		t.Fatalf("unmarshal conflict body: %v", err)
	}
	if conflictPayload.Error.Code != "revision_conflict" || conflictPayload.HeadRevision != 7 {
		t.Fatalf("unexpected conflict response: %+v", conflictPayload)
	}
}

func TestSyncRoutesUnconfiguredAndBodyLimit(t *testing.T) {
	router := newSyncTestRouter(t, nil)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, authedReq(http.MethodGet, "/v1/spaces", ""))
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when sync unconfigured, got %d", w.Code)
	}

	svc := &stubSyncService{}
	router = newSyncTestRouter(t, svc)
	huge := `{"name":"` + string(bytes.Repeat([]byte("a"), 70<<10)) + `"}`
	w = httptest.NewRecorder()
	router.ServeHTTP(w, authedReq(http.MethodPost, "/v1/spaces", huge))
	if w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized create space body, got %d", w.Code)
	}

	w = httptest.NewRecorder()
	router.ServeHTTP(w, authedReq(http.MethodPost, "/v1/spaces", `{"name":"Ok","extra":1}`))
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unknown JSON field, got %d", w.Code)
	}

	noCSRF := httptest.NewRequest(http.MethodPost, "/v1/spaces", strings.NewReader(`{"name":"Ok"}`))
	noCSRF.AddCookie(&http.Cookie{Name: "__Host-spherse_sid", Value: "valid-sid"})
	w = httptest.NewRecorder()
	router.ServeHTTP(w, noCSRF)
	if w.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when CSRF headers missing, got %d", w.Code)
	}

	svc.uploadErr = cloudsync.ErrQuotaExceeded
	w = httptest.NewRecorder()
	router.ServeHTTP(w, authedReq(http.MethodPost, "/v1/spaces/11111111-1111-4111-8111-111111111111/blobs/presign-upload", `{"blobs":[]}`))
	if w.Code != http.StatusPaymentRequired {
		t.Fatalf("expected 402 for quota exceeded, got %d", w.Code)
	}
}

func TestSyncPreAuthIPRateLimitAndUserRateLimit(t *testing.T) {
	cfg := testConfig(t)
	resolveCalls := 0
	user := &session.UserProfile{ID: "22222222-2222-4222-8222-222222222222", Provider: "github"}
	sess := &stubSessions{
		resolveFn: func(_ context.Context, rawSID string) (session.ResolveResult, error) {
			resolveCalls++
			if rawSID == "valid-sid" {
				return session.ResolveResult{Authenticated: true, User: user}, nil
			}
			return session.ResolveResult{Authenticated: false}, nil
		},
	}
	authHandlers := NewAuthHandlers(cfg, &stubUpstream{}, sess, discardLogger())
	router := NewRouter(RouterOptions{
		Config:             cfg,
		Auth:               authHandlers,
		Sync:               NewSyncHandlers(&stubSyncService{}, discardLogger()),
		Logger:             discardLogger(),
		SyncRateLimitRPS:   0.01,
		SyncRateLimitBurst: 1,
	})

	for i := 0; i < 3; i++ {
		req := httptest.NewRequest(http.MethodGet, "/v1/spaces", nil)
		req.RemoteAddr = "198.51.100.10:12345"
		req.AddCookie(&http.Cookie{Name: "__Host-spherse_sid", Value: "fake-sid"})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if i < 2 && w.Code != http.StatusUnauthorized {
			t.Fatalf("req %d expected 401, got %d", i, w.Code)
		}
		if i == 2 && w.Code != http.StatusTooManyRequests {
			t.Fatalf("req %d expected 429 from pre-auth IP limiter, got %d", i, w.Code)
		}
	}
	if resolveCalls != 2 {
		t.Fatalf("expected pre-auth IP limiter to block 3rd request before Resolve, resolveCalls=%d", resolveCalls)
	}

	req1 := authedReq(http.MethodGet, "/v1/spaces", "")
	req1.RemoteAddr = "198.51.100.11:12345"
	w1 := httptest.NewRecorder()
	router.ServeHTTP(w1, req1)
	if w1.Code != http.StatusOK {
		t.Fatalf("expected 1st authed request 200, got %d", w1.Code)
	}
	req2 := authedReq(http.MethodGet, "/v1/spaces", "")
	req2.RemoteAddr = "198.51.100.11:12346"
	w2 := httptest.NewRecorder()
	router.ServeHTTP(w2, req2)
	if w2.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 2nd authed request 429 from per-user limiter, got %d", w2.Code)
	}
}

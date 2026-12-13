package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/mengrru/Spherse/services/cloud/internal/credits"
	"github.com/mengrru/Spherse/services/cloud/internal/reqlog"
)

type stubCredits struct {
	mu          sync.Mutex
	reserveErr  error
	reserveRes  credits.ReserveForCallResult
	lastReserve credits.ReserveForCallInput
	settled     []credits.SettleRequest
	released    []string
}

func (s *stubCredits) ReserveForCall(_ context.Context, in credits.ReserveForCallInput) (credits.ReserveForCallResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lastReserve = in
	if s.reserveErr != nil {
		return credits.ReserveForCallResult{}, s.reserveErr
	}
	res := s.reserveRes
	if res.ReservationID == "" {
		res.ReservationID = "res-1"
	}
	if res.UpstreamMaxTokens == 0 {
		res.UpstreamMaxTokens = 2048
	}
	return res, nil
}

func (s *stubCredits) Settle(_ context.Context, req credits.SettleRequest) (credits.SettleResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.settled = append(s.settled, req)
	return credits.SettleResult{DebitedMicro: req.ActualMicro}, nil
}

func (s *stubCredits) Release(_ context.Context, _, reservationID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.released = append(s.released, reservationID)
	return nil
}

func TestDeepSeekAdapterWhitelistAndStreamOptions(t *testing.T) {
	adapter := NewDeepSeekAdapter("https://api.deepseek.com", "sk-test")
	spec := ModelSpec{
		PublicID:      DefaultModelID,
		Provider:      ProviderDeepSeek,
		UpstreamModel: DefaultModelID,
		Pricing:       credits.DefaultDeepSeekFlashPricing,
		MaxTokensCap:  DefaultDeepSeekMaxToks,
		Enabled:       true,
	}

	raw := []byte(`{
		"model": "deepseek-flash",
		"messages": [{"role":"user","content":[{"type":"text","text":"hello"},{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,` + strings.Repeat("A", 50000) + `"}}]}],
		"stream": true,
		"stream_options": {"include_usage": false},
		"max_completion_tokens": 5000,
		"user": "attacker",
		"logprobs": true
	}`)

	norm, err := adapter.NormalizeRequest(raw, spec)
	if err != nil {
		t.Fatalf("normalize: %v", err)
	}
	if norm.RequestedMaxTokens != 5000 {
		t.Fatalf("expected requestedMaxTokens=5000, got %d", norm.RequestedMaxTokens)
	}
	if norm.EstimatedInputToks < 2000 || norm.EstimatedInputToks > 3000 {
		t.Fatalf("expected image estimate ~2000 tokens (not base64 bytes), got %d", norm.EstimatedInputToks)
	}

	req, err := adapter.BuildHTTPRequest(context.Background(), spec, norm, 1200)
	if err != nil {
		t.Fatalf("build req: %v", err)
	}
	var sent map[string]any
	if err := json.NewDecoder(req.Body).Decode(&sent); err != nil {
		t.Fatalf("decode sent: %v", err)
	}
	if sent["max_tokens"] != float64(1200) {
		t.Fatalf("expected clamped max_tokens=1200, got %v", sent["max_tokens"])
	}
	if _, has := sent["max_completion_tokens"]; has {
		t.Fatal("max_completion_tokens must be stripped")
	}
	if _, has := sent["logprobs"]; has {
		t.Fatal("non-whitelisted field logprobs must be stripped")
	}
	so, _ := sent["stream_options"].(map[string]any)
	if so["include_usage"] != true {
		t.Fatalf("stream_options.include_usage must be forced true, got %v", sent["stream_options"])
	}

	rawBadN := []byte(`{"model":"deepseek-flash","messages":[{"role":"user","content":"hi"}],"n":5}`)
	if _, err := adapter.NormalizeRequest(rawBadN, spec); err == nil {
		t.Fatal("expected n=5 to be rejected")
	}

	rawBypassAttempt := []byte(`{"model":"deepseek-flash","messages":[{"role":"user","image_url":null,"content":"` + strings.Repeat("hello world ", 3000) + `"}]}`)
	bypassNorm, err := adapter.NormalizeRequest(rawBypassAttempt, spec)
	if err != nil {
		t.Fatalf("normalize bypass attempt: %v", err)
	}
	if bypassNorm.EstimatedInputToks < 10000 {
		t.Fatalf("sibling content must still be counted when image_url key is present, got %d", bypassNorm.EstimatedInputToks)
	}
}

func TestProxyStreamingPassthroughExactSettlementAndNoPlaintextLogs(t *testing.T) {
	var upstreamSawIncludeUsage bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-secret-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if so, ok := body["stream_options"].(map[string]any); ok && so["include_usage"] == true {
			upstreamSawIncludeUsage = true
		}
		w.Header().Set("Content-Type", "text/event-stream")
		flusher := w.(http.Flusher)
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"TOP_SECRET_REPLY\"}}]}\n\n")
		flusher.Flush()
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":1200,\"completion_tokens\":150,\"prompt_cache_hit_tokens\":1000,\"prompt_cache_miss_tokens\":200}}\n\n")
		flusher.Flush()
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		flusher.Flush()
	}))
	defer upstream.Close()

	var logBuf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))

	reg := NewRegistry(nil, NewDeepSeekAdapter(upstream.URL, "sk-secret-key"))
	cred := &stubCredits{}
	proxy := NewProxy(ProxyOptions{
		Registry:   reg,
		Credits:    cred,
		HTTPClient: upstream.Client(),
		Logger:     logger,
	})

	req := httptest.NewRequest(http.MethodPost, "/v1/llm/chat/completions", strings.NewReader(`{
		"model":"deepseek-flash",
		"stream":true,
		"messages":[{"role":"user","content":"TOP_SECRET_PROMPT"}]
	}`))
	ctx := reqlog.WithRequestID(req.Context(), "req-test-1")
	ctx = reqlog.WithCFRay(ctx, "8f9a1b2c3d4e5f60-SIN")
	req = req.WithContext(ctx)
	rec := httptest.NewRecorder()
	proxy.ServeChatCompletions(rec, req, "user-1", bytes.Repeat([]byte{2}, 32))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d body=%s", rec.Code, rec.Body.String())
	}
	if !upstreamSawIncludeUsage {
		t.Fatal("upstream must receive stream_options.include_usage=true")
	}
	if !strings.Contains(rec.Body.String(), "TOP_SECRET_REPLY") || !strings.Contains(rec.Body.String(), "data: [DONE]") {
		t.Fatalf("unexpected sse output: %s", rec.Body.String())
	}
	if len(cred.settled) != 1 {
		t.Fatalf("expected 1 settle call, got %d", len(cred.settled))
	}
	got := cred.settled[0]
	if got.SettlementMode != "exact" || got.Usage.CacheHitTokens != 1000 || got.Usage.CacheMissTokens != 200 || got.Usage.CompletionTokens != 150 {
		t.Fatalf("unexpected settled usage: %+v", got)
	}
	wantCost := int64(1000*4 + 200*200 + 150*800)
	if got.ActualMicro != wantCost {
		t.Fatalf("expected cost %d, got %d", wantCost, got.ActualMicro)
	}
	if strings.Contains(logBuf.String(), "TOP_SECRET_PROMPT") || strings.Contains(logBuf.String(), "TOP_SECRET_REPLY") || strings.Contains(logBuf.String(), "sk-secret-key") {
		t.Fatalf("sensitive content leaked into logs: %s", logBuf.String())
	}
	if !strings.Contains(logBuf.String(), `"msg":"llm request settled"`) || !strings.Contains(logBuf.String(), `"request_id":"req-test-1"`) || !strings.Contains(logBuf.String(), `"cf_ray":"8f9a1b2c3d4e5f60-SIN"`) {
		t.Fatalf("expected structured settlement summary log with request_id and cf_ray, got: %s", logBuf.String())
	}
}

func TestProxyReturns402OnInsufficientCreditsAndReleasesOnUpstreamError(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"code":"context_length_exceeded","message":"secret prompt echo"}}`))
	}))
	defer upstream.Close()

	reg := NewRegistry(nil, NewDeepSeekAdapter(upstream.URL, "sk-test"))

	cred402 := &stubCredits{reserveErr: credits.ErrInsufficientCredits}
	proxy402 := NewProxy(ProxyOptions{Registry: reg, Credits: cred402, HTTPClient: upstream.Client()})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/llm/chat/completions", strings.NewReader(`{"model":"deepseek-flash","messages":[{"role":"user","content":"hi"}]}`))
	proxy402.ServeChatCompletions(rec, req, "user-1", bytes.Repeat([]byte{1}, 32))
	if rec.Code != http.StatusPaymentRequired || !strings.Contains(rec.Body.String(), `"insufficient_credits"`) {
		t.Fatalf("expected 402 insufficient_credits, got %d %s", rec.Code, rec.Body.String())
	}

	credErr := &stubCredits{}
	proxyErr := NewProxy(ProxyOptions{Registry: reg, Credits: credErr, HTTPClient: upstream.Client()})
	rec2 := httptest.NewRecorder()
	req2 := httptest.NewRequest(http.MethodPost, "/v1/llm/chat/completions", strings.NewReader(`{"model":"deepseek-flash","messages":[{"role":"user","content":"hi"}]}`))
	proxyErr.ServeChatCompletions(rec2, req2, "user-1", bytes.Repeat([]byte{1}, 32))
	if rec2.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec2.Code)
	}
	if strings.Contains(rec2.Body.String(), "secret prompt echo") {
		t.Fatalf("raw upstream error message leaked: %s", rec2.Body.String())
	}
	if len(credErr.released) != 1 {
		t.Fatalf("expected reservation to be released on upstream 400, got %v", credErr.released)
	}
}

type flushSignalWriter struct {
	*httptest.ResponseRecorder
	once     sync.Once
	onFlushed chan struct{}
}

func (w *flushSignalWriter) Write(p []byte) (int, error) {
	n, err := w.ResponseRecorder.Write(p)
	if n > 0 && bytes.Contains(p, []byte("partial output")) {
		w.once.Do(func() { close(w.onFlushed) })
	}
	return n, err
}

func TestProxyDisconnectEstimatesSettlement(t *testing.T) {
	releaseUpstream := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		flusher := w.(http.Flusher)
		_, _ = fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial output text here\"}}]}\n\n")
		flusher.Flush()
		select {
		case <-r.Context().Done():
		case <-releaseUpstream:
		}
	}))
	defer upstream.Close()
	defer close(releaseUpstream)

	reg := NewRegistry(nil, NewDeepSeekAdapter(upstream.URL, "sk-test"))
	cred := &stubCredits{}
	proxy := NewProxy(ProxyOptions{Registry: reg, Credits: cred, HTTPClient: upstream.Client()})

	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest(http.MethodPost, "/v1/llm/chat/completions", strings.NewReader(`{"model":"deepseek-flash","stream":true,"messages":[{"role":"user","content":"hello"}]}`)).WithContext(ctx)
	flushed := make(chan struct{})
	rec := &flushSignalWriter{ResponseRecorder: httptest.NewRecorder(), onFlushed: flushed}

	done := make(chan struct{})
	go func() {
		defer close(done)
		proxy.ServeChatCompletions(rec, req, "user-1", bytes.Repeat([]byte{1}, 32))
	}()
	<-flushed
	cancel()
	<-done

	if len(cred.settled) != 1 {
		t.Fatalf("expected disconnect settlement, got %d settled, %d released", len(cred.settled), len(cred.released))
	}
	if cred.settled[0].SettlementMode != "estimated_disconnect" {
		t.Fatalf("expected estimated_disconnect, got %+v", cred.settled[0])
	}
	if cred.settled[0].Usage.CompletionTokens <= 0 {
		t.Fatalf("expected positive estimated output tokens, got %+v", cred.settled[0].Usage)
	}
}

func TestNormalizeOpenAIUsageFallbacks(t *testing.T) {
	u := normalizeOpenAIUsage(&openAIUsage{
		PromptTokens:     500,
		CompletionTokens: 100,
		PromptTokensDetails: &struct {
			CachedTokens int `json:"cached_tokens"`
		}{CachedTokens: 300},
	})
	if u.CacheHitTokens != 300 || u.CacheMissTokens != 200 || u.CompletionTokens != 100 {
		t.Fatalf("unexpected fallback usage: %+v", u)
	}
	_ = errors.New
}

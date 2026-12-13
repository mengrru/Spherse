package llm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/credits"
	"github.com/mengrru/Spherse/services/cloud/internal/reqlog"
	"github.com/mengrru/Spherse/services/cloud/internal/supabase"
)

const (
	MaxRequestBodyBytes      = 10 << 20
	maxNonStreamRespBytes    = 10 << 20
	maxUpstreamErrorBytes    = 16 << 10
	maxSSELineBytes          = 4 << 20
	defaultStreamMaxDuration = 8 * time.Minute
	defaultChunkWriteTimeout = 60 * time.Second
	defaultBodyReadTimeout   = 60 * time.Second
	settlementTimeout        = 10 * time.Second
)

type CreditsManager interface {
	ReserveForCall(ctx context.Context, in credits.ReserveForCallInput) (credits.ReserveForCallResult, error)
	Settle(ctx context.Context, req credits.SettleRequest) (credits.SettleResult, error)
	Release(ctx context.Context, userID, reservationID string) error
}

type ProxyOptions struct {
	Registry          *Registry
	Credits           CreditsManager
	HTTPClient        *http.Client
	DrainContext      context.Context
	StreamMaxDuration time.Duration
	ChunkWriteTimeout time.Duration
	Logger            *slog.Logger
}

type Proxy struct {
	registry          *Registry
	credits           CreditsManager
	httpClient        *http.Client
	drainCtx          context.Context
	streamMaxDuration time.Duration
	chunkWriteTimeout time.Duration
	logger            *slog.Logger

	bgMu     sync.Mutex
	stopping bool
	bgWG     sync.WaitGroup
}

func NewStreamingHTTPClient() *http.Client {
	tr := supabase.NewPooledTransport()
	tr.ResponseHeaderTimeout = 90 * time.Second
	return &http.Client{
		Timeout:       0,
		Transport:     tr,
		CheckRedirect: supabase.ForbidRedirects,
	}
}

func NewProxy(opts ProxyOptions) *Proxy {
	client := opts.HTTPClient
	if client == nil {
		client = NewStreamingHTTPClient()
	} else if client.CheckRedirect == nil {
		cloned := *client
		cloned.CheckRedirect = supabase.ForbidRedirects
		client = &cloned
	}
	drainCtx := opts.DrainContext
	if drainCtx == nil {
		drainCtx = context.Background()
	}
	streamMax := opts.StreamMaxDuration
	if streamMax <= 0 {
		streamMax = defaultStreamMaxDuration
	}
	chunkWrite := opts.ChunkWriteTimeout
	if chunkWrite <= 0 {
		chunkWrite = defaultChunkWriteTimeout
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	return &Proxy{
		registry:          opts.Registry,
		credits:           opts.Credits,
		httpClient:        client,
		drainCtx:          drainCtx,
		streamMaxDuration: streamMax,
		chunkWriteTimeout: chunkWrite,
		logger:            logger,
	}
}

func (p *Proxy) WaitBackground() {
	p.bgMu.Lock()
	p.stopping = true
	p.bgMu.Unlock()
	p.bgWG.Wait()
}

type proxyErrorEnvelope struct {
	Error proxyErrorDetail `json:"error"`
}

type proxyErrorDetail struct {
	Code    string `json:"code"`
	Type    string `json:"type"`
	Message string `json:"message"`
}

func writeProxyError(w http.ResponseWriter, status int, code, errType, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(proxyErrorEnvelope{
		Error: proxyErrorDetail{
			Code:    code,
			Type:    errType,
			Message: message,
		},
	})
}

func (p *Proxy) ServeChatCompletions(w http.ResponseWriter, r *http.Request, userID string, sidHash []byte) {
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})
	_ = rc.SetReadDeadline(time.Now().Add(defaultBodyReadTimeout))

	rawBody, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeProxyError(w, http.StatusRequestEntityTooLarge, "request_too_large", "invalid_request_error", "Request body exceeds size limit")
			return
		}
		writeProxyError(w, http.StatusBadRequest, "invalid_request", "invalid_request_error", "Failed to read request body")
		return
	}

	var envelope struct {
		Model string `json:"model"`
	}
	if err := json.Unmarshal(rawBody, &envelope); err != nil {
		writeProxyError(w, http.StatusBadRequest, "invalid_request", "invalid_request_error", "Request body must be valid JSON")
		return
	}
	if strings.TrimSpace(envelope.Model) == "" {
		writeProxyError(w, http.StatusBadRequest, "invalid_request", "invalid_request_error", "model is required")
		return
	}

	spec, adapter, modelKnown, adapterReady := p.registry.Resolve(envelope.Model)
	if !modelKnown {
		writeProxyError(w, http.StatusBadRequest, "unsupported_model", "invalid_request_error", "Requested model is not supported")
		return
	}
	if !adapterReady {
		writeProxyError(w, http.StatusServiceUnavailable, "llm_proxy_disabled", "service_unavailable", "LLM proxy is not configured")
		return
	}

	normReq, err := adapter.NormalizeRequest(rawBody, spec)
	if err != nil {
		writeProxyError(w, http.StatusBadRequest, "invalid_request", "invalid_request_error", err.Error())
		return
	}

	startedAt := time.Now()
	reqLogger := reqlog.Logger(r.Context(), p.logger)

	if p.drainCtx.Err() != nil {
		writeProxyError(w, http.StatusServiceUnavailable, "service_shutting_down", "service_unavailable", "Service is shutting down")
		return
	}

	reserveRes, err := p.credits.ReserveForCall(r.Context(), credits.ReserveForCallInput{
		UserID:             userID,
		SessionIDHash:      sidHash,
		Provider:           spec.Provider,
		ModelID:            spec.PublicID,
		Pricing:            spec.Pricing,
		EstimatedInputToks: normReq.EstimatedInputToks,
		RequestedMaxTokens: normReq.RequestedMaxTokens,
		ModelMaxTokensCap:  spec.MaxTokensCap,
	})
	if err != nil {
		switch {
		case errors.Is(err, credits.ErrSessionRevoked):
			writeProxyError(w, http.StatusUnauthorized, "session_revoked", "authentication_error", "Session is no longer active")
		case errors.Is(err, credits.ErrInsufficientCredits):
			writeProxyError(w, http.StatusPaymentRequired, "insufficient_credits", "insufficient_credits", "Your free Spherse credits have been exhausted.")
		case errors.Is(err, credits.ErrTooManyConcurrent):
			writeProxyError(w, http.StatusTooManyRequests, "too_many_concurrent_requests", "rate_limit_error", "Too many concurrent requests")
		case errors.Is(err, context.Canceled):
			return
		default:
			reqLogger.Error("credit reserve failed", "user_id", userID, "model", spec.PublicID, "err", err)
			writeProxyError(w, http.StatusInternalServerError, "internal_error", "server_error", "Failed to reserve credits")
		}
		return
	}

	upstreamCtx, cancelUpstream := p.deriveUpstreamContext(r.Context())
	defer cancelUpstream()

	upstreamReq, err := adapter.BuildHTTPRequest(upstreamCtx, spec, normReq, reserveRes.UpstreamMaxTokens)
	if err != nil {
		p.finalizeRelease(reqLogger, userID, reserveRes.ReservationID)
		reqLogger.Error("build upstream llm request failed", "provider", spec.Provider, "model", spec.PublicID, "err", err)
		writeProxyError(w, http.StatusServiceUnavailable, "llm_proxy_disabled", "service_unavailable", "LLM proxy is not configured")
		return
	}

	resp, err := p.httpClient.Do(upstreamReq)
	if err != nil {
		if r.Context().Err() != nil && p.drainCtx.Err() == nil {
			estUsage := credits.Usage{
				PromptTokens:    normReq.EstimatedInputToks,
				CacheMissTokens: normReq.EstimatedInputToks,
			}
			p.finalizeSettle(reqLogger, settleMeta{
				userID:        userID,
				reservationID: reserveRes.ReservationID,
				spec:          spec,
				stream:        normReq.Stream,
				startedAt:     startedAt,
				ttftMs:        -1,
			}, estUsage, "estimated_disconnect")
			return
		}
		p.finalizeRelease(reqLogger, userID, reserveRes.ReservationID)
		if p.drainCtx.Err() != nil {
			writeProxyError(w, http.StatusServiceUnavailable, "service_shutting_down", "service_unavailable", "Service is shutting down")
			return
		}
		reqLogger.Warn("upstream llm request failed", "provider", spec.Provider, "model", spec.PublicID, "err", err)
		writeProxyError(w, http.StatusBadGateway, "upstream_error", "api_error", "Upstream LLM request failed")
		return
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		defer func() {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
			_ = resp.Body.Close()
		}()
		p.finalizeRelease(reqLogger, userID, reserveRes.ReservationID)
		errCode, rawErrType := parseSafeUpstreamErrorCode(resp.Body)
		status, pubCode, pubType, pubMsg := mapUpstreamError(resp.StatusCode, errCode)
		reqLogger.Warn("upstream llm returned non-2xx", "provider", spec.Provider, "model", spec.PublicID, "upstream_status", resp.StatusCode, "upstream_code", errCode, "upstream_type", rawErrType)
		writeProxyError(w, status, pubCode, pubType, pubMsg)
		return
	}

	if normReq.Stream {
		defer func() {
			cancelUpstream()
			_ = resp.Body.Close()
		}()
		p.handleStreamingResponse(reqLogger, w, r, rc, resp.Body, userID, reserveRes.ReservationID, spec, normReq.EstimatedInputToks, startedAt)
		return
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		_ = resp.Body.Close()
	}()
	p.handleNonStreamingResponse(reqLogger, w, r, resp.Body, userID, reserveRes.ReservationID, spec, normReq.EstimatedInputToks, startedAt)
}

func (p *Proxy) deriveUpstreamContext(reqCtx context.Context) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithTimeout(reqCtx, p.streamMaxDuration)
	stopDrain := context.AfterFunc(p.drainCtx, cancel)
	return ctx, func() {
		stopDrain()
		cancel()
	}
}

func (p *Proxy) handleStreamingResponse(
	reqLogger *slog.Logger,
	w http.ResponseWriter,
	r *http.Request,
	rc *http.ResponseController,
	body io.Reader,
	userID string,
	reservationID string,
	spec ModelSpec,
	estInputToks int,
	startedAt time.Time,
) {
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	_ = rc.Flush()

	reader := bufio.NewReaderSize(body, 32<<10)
	var capturedUsage *credits.Usage
	var emittedOutputBytes int
	clientDisconnected := false
	ttftMs := int64(-1)

	for {
		line, readErr := readLineCapped(reader, maxSSELineBytes)
		if len(line) > 0 {
			if ttftMs < 0 {
				ttftMs = time.Since(startedAt).Milliseconds()
			}
			u, outBytes := inspectSSELine(line)
			if u != nil {
				capturedUsage = u
			}
			emittedOutputBytes += outBytes

			_ = rc.SetWriteDeadline(time.Now().Add(p.chunkWriteTimeout))
			if _, writeErr := w.Write(line); writeErr != nil {
				clientDisconnected = true
				break
			}
			if flushErr := rc.Flush(); flushErr != nil {
				clientDisconnected = true
				break
			}
		}
		if readErr != nil {
			if !errors.Is(readErr, io.EOF) {
				if r.Context().Err() != nil || p.drainCtx.Err() != nil {
					clientDisconnected = true
				} else {
					reqLogger.Warn("upstream sse read interrupted", "provider", spec.Provider, "model", spec.PublicID, "err", readErr)
				}
			}
			break
		}
	}

	meta := settleMeta{
		userID:        userID,
		reservationID: reservationID,
		spec:          spec,
		stream:        true,
		startedAt:     startedAt,
		ttftMs:        ttftMs,
	}
	if capturedUsage != nil {
		p.finalizeSettle(reqLogger, meta, *capturedUsage, "exact")
		return
	}
	if emittedOutputBytes > 0 || clientDisconnected || r.Context().Err() != nil || p.drainCtx.Err() != nil {
		estOut := emittedOutputBytes / bytesPerTokenEstimate
		if emittedOutputBytes > 0 && estOut == 0 {
			estOut = 1
		}
		estUsage := credits.Usage{
			PromptTokens:     estInputToks,
			CacheMissTokens:  estInputToks,
			CompletionTokens: estOut,
		}
		p.finalizeSettle(reqLogger, meta, estUsage, "estimated_disconnect")
		return
	}
	p.finalizeRelease(reqLogger, userID, reservationID)
}

func (p *Proxy) handleNonStreamingResponse(
	reqLogger *slog.Logger,
	w http.ResponseWriter,
	r *http.Request,
	body io.Reader,
	userID string,
	reservationID string,
	spec ModelSpec,
	estInputToks int,
	startedAt time.Time,
) {
	meta := settleMeta{
		userID:        userID,
		reservationID: reservationID,
		spec:          spec,
		stream:        false,
		startedAt:     startedAt,
		ttftMs:        -1,
	}
	payload, err := io.ReadAll(io.LimitReader(body, maxNonStreamRespBytes))
	if err != nil {
		if r.Context().Err() != nil || p.drainCtx.Err() != nil {
			estUsage := credits.Usage{PromptTokens: estInputToks, CacheMissTokens: estInputToks}
			p.finalizeSettle(reqLogger, meta, estUsage, "estimated_disconnect")
			return
		}
		p.finalizeRelease(reqLogger, userID, reservationID)
		writeProxyError(w, http.StatusBadGateway, "upstream_error", "api_error", "Failed to read upstream response")
		return
	}

	var parsed struct {
		Usage *openAIUsage `json:"usage"`
	}
	_ = json.Unmarshal(payload, &parsed)

	if parsed.Usage != nil {
		u := normalizeOpenAIUsage(parsed.Usage)
		p.finalizeSettle(reqLogger, meta, u, "exact")
	} else {
		estOut := max(1, len(payload)/bytesPerTokenEstimate)
		estUsage := credits.Usage{
			PromptTokens:     estInputToks,
			CacheMissTokens:  estInputToks,
			CompletionTokens: estOut,
		}
		p.finalizeSettle(reqLogger, meta, estUsage, "estimated_fallback")
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

type settleMeta struct {
	userID        string
	reservationID string
	spec          ModelSpec
	stream        bool
	startedAt     time.Time
	ttftMs        int64
}

func (p *Proxy) finalizeSettle(reqLogger *slog.Logger, meta settleMeta, usage credits.Usage, mode string) {
	p.trackFinalize(func() {
		ctx, cancel := context.WithTimeout(context.Background(), settlementTimeout)
		defer cancel()
		actual := credits.CalculateCostMicro(usage, meta.spec.Pricing)
		res, err := p.credits.Settle(ctx, credits.SettleRequest{
			ReservationID:  meta.reservationID,
			UserID:         meta.userID,
			ActualMicro:    actual,
			Usage:          usage,
			SettlementMode: mode,
		})
		if err != nil {
			reqLogger.Error("credit settlement failed", "user_id", meta.userID, "reservation_id", meta.reservationID, "mode", mode, "err", err)
			return
		}
		attrs := []any{
			"user_id", meta.userID,
			"provider", meta.spec.Provider,
			"model", meta.spec.PublicID,
			"reservation_id", meta.reservationID,
			"stream", meta.stream,
			"mode", mode,
			"prompt_tokens", usage.PromptTokens,
			"cache_hit_tokens", usage.CacheHitTokens,
			"completion_tokens", usage.CompletionTokens,
			"actual_micro", actual,
			"debited_micro", res.DebitedMicro,
			"duration_ms", time.Since(meta.startedAt).Milliseconds(),
		}
		if meta.ttftMs >= 0 {
			attrs = append(attrs, "ttft_ms", meta.ttftMs)
		}
		if res.UncollectedMicro > 0 {
			attrs = append(attrs, "uncollected_micro", res.UncollectedMicro)
			reqLogger.Warn("llm request settled with uncollected shortfall", attrs...)
			return
		}
		reqLogger.Info("llm request settled", attrs...)
	})
}

func (p *Proxy) finalizeRelease(reqLogger *slog.Logger, userID, reservationID string) {
	p.trackFinalize(func() {
		ctx, cancel := context.WithTimeout(context.Background(), settlementTimeout)
		defer cancel()
		if err := p.credits.Release(ctx, userID, reservationID); err != nil {
			reqLogger.Error("credit reservation release failed", "user_id", userID, "reservation_id", reservationID, "err", err)
		}
	})
}

func (p *Proxy) trackFinalize(fn func()) {
	p.bgMu.Lock()
	added := !p.stopping
	if added {
		p.bgWG.Add(1)
	}
	p.bgMu.Unlock()
	if added {
		defer p.bgWG.Done()
	}
	fn()
}

type openAIUsage struct {
	PromptTokens         int `json:"prompt_tokens"`
	CompletionTokens     int `json:"completion_tokens"`
	PromptCacheHitTokens int `json:"prompt_cache_hit_tokens"`
	PromptCacheMissToks  int `json:"prompt_cache_miss_tokens"`
	PromptTokensDetails  *struct {
		CachedTokens int `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
}

func normalizeOpenAIUsage(raw *openAIUsage) credits.Usage {
	if raw == nil {
		return credits.Usage{}
	}
	prompt := max(0, raw.PromptTokens)
	completion := max(0, raw.CompletionTokens)
	cacheHit := max(0, raw.PromptCacheHitTokens)
	if raw.PromptTokensDetails != nil && raw.PromptTokensDetails.CachedTokens > cacheHit {
		cacheHit = raw.PromptTokensDetails.CachedTokens
	}
	if prompt > 0 && cacheHit > prompt {
		cacheHit = prompt
	}
	cacheMiss := max(0, raw.PromptCacheMissToks)
	if cacheMiss == 0 && prompt > cacheHit {
		cacheMiss = prompt - cacheHit
	}
	if prompt == 0 {
		prompt = cacheHit + cacheMiss
	}
	return credits.Usage{
		PromptTokens:     prompt,
		CacheHitTokens:   cacheHit,
		CacheMissTokens:  cacheMiss,
		CompletionTokens: completion,
	}
}

func inspectSSELine(line []byte) (*credits.Usage, int) {
	trimmed := bytes.TrimRight(line, "\r\n")
	if !bytes.HasPrefix(trimmed, []byte("data:")) {
		return nil, 0
	}
	payload := bytes.TrimSpace(trimmed[len("data:"):])
	if len(payload) == 0 || bytes.Equal(payload, []byte("[DONE]")) {
		return nil, 0
	}
	var chunk struct {
		Choices []struct {
			Delta struct {
				Content          string          `json:"content"`
				ReasoningContent string          `json:"reasoning_content"`
				ToolCalls        json.RawMessage `json:"tool_calls"`
			} `json:"delta"`
		} `json:"choices"`
		Usage *openAIUsage `json:"usage"`
	}
	if err := json.Unmarshal(payload, &chunk); err != nil {
		return nil, 0
	}
	outBytes := 0
	for _, ch := range chunk.Choices {
		outBytes += len(ch.Delta.Content) + len(ch.Delta.ReasoningContent) + len(ch.Delta.ToolCalls)
	}
	if chunk.Usage != nil {
		u := normalizeOpenAIUsage(chunk.Usage)
		return &u, outBytes
	}
	return nil, outBytes
}

func readLineCapped(r *bufio.Reader, maxLen int) ([]byte, error) {
	var out []byte
	for {
		frag, err := r.ReadSlice('\n')
		if len(out)+len(frag) > maxLen {
			return nil, errors.New("sse line exceeds maximum allowed length")
		}
		out = append(out, frag...)
		if err == nil {
			return out, nil
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		return out, err
	}
}

func parseSafeUpstreamErrorCode(body io.Reader) (string, string) {
	raw, _ := io.ReadAll(io.LimitReader(body, maxUpstreamErrorBytes))
	var parsed struct {
		Error struct {
			Code string `json:"code"`
			Type string `json:"type"`
		} `json:"error"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", "api_error"
	}
	errType := strings.TrimSpace(parsed.Error.Type)
	if errType == "" {
		errType = "api_error"
	}
	return strings.TrimSpace(parsed.Error.Code), errType
}

func mapUpstreamError(status int, upstreamCode string) (int, string, string, string) {
	switch {
	case status == http.StatusBadRequest || status == http.StatusUnprocessableEntity:
		if upstreamCode == "context_length_exceeded" {
			return http.StatusBadRequest, "context_length_exceeded", "invalid_request_error", "Input exceeds model context length"
		}
		return http.StatusBadRequest, "invalid_request", "invalid_request_error", "Invalid request rejected by upstream model provider"
	case status == http.StatusTooManyRequests:
		return http.StatusTooManyRequests, "upstream_rate_limited", "rate_limit_error", "Upstream model provider is temporarily rate limited"
	case status >= 500:
		return http.StatusBadGateway, "upstream_unavailable", "service_unavailable", "Upstream model provider is temporarily unavailable"
	default:
		return http.StatusBadGateway, "upstream_error", "api_error", "Upstream model provider returned an error"
	}
}

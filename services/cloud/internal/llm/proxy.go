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
			p.logger.Error("credit reserve failed", "user_id", userID, "model", spec.PublicID, "err", err)
			writeProxyError(w, http.StatusInternalServerError, "internal_error", "server_error", "Failed to reserve credits")
		}
		return
	}

	upstreamCtx, cancelUpstream := p.deriveUpstreamContext(r.Context())
	defer cancelUpstream()

	upstreamReq, err := adapter.BuildHTTPRequest(upstreamCtx, spec, normReq, reserveRes.UpstreamMaxTokens)
	if err != nil {
		p.finalizeRelease(userID, reserveRes.ReservationID)
		p.logger.Error("build upstream llm request failed", "provider", spec.Provider, "model", spec.PublicID, "err", err)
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
			p.finalizeSettle(userID, reserveRes.ReservationID, estUsage, spec.Pricing, "estimated_disconnect")
			return
		}
		p.finalizeRelease(userID, reserveRes.ReservationID)
		if p.drainCtx.Err() != nil {
			writeProxyError(w, http.StatusServiceUnavailable, "service_shutting_down", "service_unavailable", "Service is shutting down")
			return
		}
		p.logger.Warn("upstream llm request failed", "provider", spec.Provider, "model", spec.PublicID, "err", err)
		writeProxyError(w, http.StatusBadGateway, "upstream_error", "api_error", "Upstream LLM request failed")
		return
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		defer func() {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
			_ = resp.Body.Close()
		}()
		p.finalizeRelease(userID, reserveRes.ReservationID)
		errCode, rawErrType := parseSafeUpstreamErrorCode(resp.Body)
		status, pubCode, pubType, pubMsg := mapUpstreamError(resp.StatusCode, errCode)
		p.logger.Warn("upstream llm returned non-2xx", "provider", spec.Provider, "model", spec.PublicID, "upstream_status", resp.StatusCode, "upstream_code", errCode, "upstream_type", rawErrType)
		writeProxyError(w, status, pubCode, pubType, pubMsg)
		return
	}

	if normReq.Stream {
		defer func() {
			cancelUpstream()
			_ = resp.Body.Close()
		}()
		p.handleStreamingResponse(w, r, rc, resp.Body, userID, reserveRes.ReservationID, spec, normReq.EstimatedInputToks)
		return
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		_ = resp.Body.Close()
	}()
	p.handleNonStreamingResponse(w, r, resp.Body, userID, reserveRes.ReservationID, spec, normReq.EstimatedInputToks)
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
	w http.ResponseWriter,
	r *http.Request,
	rc *http.ResponseController,
	body io.Reader,
	userID string,
	reservationID string,
	spec ModelSpec,
	estInputToks int,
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

	for {
		line, readErr := readLineCapped(reader, maxSSELineBytes)
		if len(line) > 0 {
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
					p.logger.Warn("upstream sse read interrupted", "provider", spec.Provider, "model", spec.PublicID, "err", readErr)
				}
			}
			break
		}
	}

	if capturedUsage != nil {
		p.finalizeSettle(userID, reservationID, *capturedUsage, spec.Pricing, "exact")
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
		p.finalizeSettle(userID, reservationID, estUsage, spec.Pricing, "estimated_disconnect")
		return
	}
	p.finalizeRelease(userID, reservationID)
}

func (p *Proxy) handleNonStreamingResponse(
	w http.ResponseWriter,
	r *http.Request,
	body io.Reader,
	userID string,
	reservationID string,
	spec ModelSpec,
	estInputToks int,
) {
	payload, err := io.ReadAll(io.LimitReader(body, maxNonStreamRespBytes))
	if err != nil {
		if r.Context().Err() != nil || p.drainCtx.Err() != nil {
			estUsage := credits.Usage{PromptTokens: estInputToks, CacheMissTokens: estInputToks}
			p.finalizeSettle(userID, reservationID, estUsage, spec.Pricing, "estimated_disconnect")
			return
		}
		p.finalizeRelease(userID, reservationID)
		writeProxyError(w, http.StatusBadGateway, "upstream_error", "api_error", "Failed to read upstream response")
		return
	}

	var parsed struct {
		Usage *openAIUsage `json:"usage"`
	}
	_ = json.Unmarshal(payload, &parsed)

	if parsed.Usage != nil {
		u := normalizeOpenAIUsage(parsed.Usage)
		p.finalizeSettle(userID, reservationID, u, spec.Pricing, "exact")
	} else {
		estOut := max(1, len(payload)/bytesPerTokenEstimate)
		estUsage := credits.Usage{
			PromptTokens:     estInputToks,
			CacheMissTokens:  estInputToks,
			CompletionTokens: estOut,
		}
		p.finalizeSettle(userID, reservationID, estUsage, spec.Pricing, "estimated_fallback")
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (p *Proxy) finalizeSettle(userID, reservationID string, usage credits.Usage, pricing credits.Pricing, mode string) {
	p.trackFinalize(func() {
		ctx, cancel := context.WithTimeout(context.Background(), settlementTimeout)
		defer cancel()
		actual := credits.CalculateCostMicro(usage, pricing)
		res, err := p.credits.Settle(ctx, credits.SettleRequest{
			ReservationID:  reservationID,
			UserID:         userID,
			ActualMicro:    actual,
			Usage:          usage,
			SettlementMode: mode,
		})
		if err != nil {
			p.logger.Error("credit settlement failed", "user_id", userID, "reservation_id", reservationID, "mode", mode, "err", err)
			return
		}
		if res.UncollectedMicro > 0 {
			p.logger.Warn("credit settlement had uncollected shortfall", "user_id", userID, "reservation_id", reservationID, "uncollected_micro", res.UncollectedMicro, "mode", mode)
		}
	})
}

func (p *Proxy) finalizeRelease(userID, reservationID string) {
	p.trackFinalize(func() {
		ctx, cancel := context.WithTimeout(context.Background(), settlementTimeout)
		defer cancel()
		if err := p.credits.Release(ctx, userID, reservationID); err != nil {
			p.logger.Error("credit reservation release failed", "user_id", userID, "reservation_id", reservationID, "err", err)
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

package httpapi

import (
	"log/slog"
	"net/http"

	"golang.org/x/time/rate"

	"github.com/mengrru/Spherse/services/cloud/internal/config"
	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
)

const (
	defaultSmallBodyBytes = 64 << 10
)

type RouterOptions struct {
	Config             *config.Config
	Auth               *AuthHandlers
	Credits            *CreditsHandlers
	LLM                *LLMHandlers
	Sync               *SyncHandlers
	LLMTokens          *crypto.LLMTokenManager
	ReadinessChecks    []ReadinessCheck
	Logger             *slog.Logger
	RateLimitRPS       rate.Limit
	RateLimitBurst     int
	LLMRateLimitRPS    rate.Limit
	LLMRateLimitBurst  int
	SyncRateLimitRPS   rate.Limit
	SyncRateLimitBurst int
}

func NewRouter(opts RouterOptions) http.Handler {
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	rps := opts.RateLimitRPS
	burst := opts.RateLimitBurst
	if rps == 0 {
		rps = 5
	}
	if burst == 0 {
		burst = 20
	}
	llmRPS := opts.LLMRateLimitRPS
	llmBurst := opts.LLMRateLimitBurst
	if llmRPS == 0 {
		llmRPS = 2
	}
	if llmBurst == 0 {
		llmBurst = 10
	}
	syncRPS := opts.SyncRateLimitRPS
	syncBurst := opts.SyncRateLimitBurst
	if syncRPS == 0 {
		syncRPS = 10
	}
	if syncBurst == 0 {
		syncBurst = 30
	}

	llmTokens := opts.LLMTokens
	if llmTokens == nil && opts.Auth != nil {
		llmTokens = opts.Auth.llmTokens
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", handleHealthz)
	mux.HandleFunc("GET /readyz", handleReadyz(opts.ReadinessChecks))
	mux.HandleFunc("GET /v1/auth/login", opts.Auth.HandleLogin)
	mux.HandleFunc("GET /v1/auth/callback", opts.Auth.HandleCallback)
	mux.HandleFunc("GET /v1/auth/me", opts.Auth.HandleMe)
	mux.Handle("POST /v1/auth/logout", withMaxBodyBytes(defaultSmallBodyBytes, http.HandlerFunc(opts.Auth.HandleLogout)))
	mux.Handle("POST /v1/auth/llm-token", withMaxBodyBytes(defaultSmallBodyBytes, opts.Auth.RequireAuth(http.HandlerFunc(opts.Auth.HandleLLMToken))))

	creditsHandler := opts.Credits
	if creditsHandler == nil {
		creditsHandler = NewCreditsHandlers(nil, logger)
	}
	mux.Handle("GET /v1/credits/balance", opts.Auth.RequireAuth(http.HandlerFunc(creditsHandler.HandleGetBalance)))

	llmHandler := opts.LLM
	if llmHandler == nil {
		llmHandler = NewLLMHandlers(nil)
	}
	llmIPRate := newIPRateLimiter(llmRPS*2, llmBurst*2)
	llmUserRate := newIPRateLimiter(llmRPS, llmBurst)
	mux.Handle(
		"POST /v1/llm/chat/completions",
		withLLMRateLimit(
			opts.Config,
			llmIPRate,
			RequireLLMToken(
				llmTokens,
				llmUserRate,
				withMaxBodyBytes(DefaultLLMMaxBodyBytes(), http.HandlerFunc(llmHandler.HandleChatCompletions)),
			),
		),
	)

	syncHandler := opts.Sync
	if syncHandler == nil {
		syncHandler = NewSyncHandlers(nil, logger)
	}
	syncIPRate := newIPRateLimiter(syncRPS*2, syncBurst*2)
	syncUserRate := newIPRateLimiter(syncRPS, syncBurst)
	wrapSync := func(maxBytes int64, fn http.HandlerFunc) http.Handler {
		var h http.Handler = fn
		if maxBytes > 0 {
			h = withMaxBodyBytes(maxBytes, h)
		}
		h = withSyncUserRateLimit(syncUserRate, h)
		h = opts.Auth.RequireAuth(h)
		return withSyncIPRateLimit(opts.Config, syncIPRate, h)
	}
	mux.Handle("GET /v1/spaces", wrapSync(0, syncHandler.HandleListSpaces))
	mux.Handle("POST /v1/spaces", wrapSync(defaultSmallBodyBytes, syncHandler.HandleCreateSpace))
	mux.Handle("GET /v1/spaces/{spaceId}", wrapSync(0, syncHandler.HandleGetSpace))
	mux.Handle("DELETE /v1/spaces/{spaceId}", wrapSync(0, syncHandler.HandleDeleteSpace))
	mux.Handle("GET /v1/spaces/{spaceId}/changes", wrapSync(0, syncHandler.HandleGetChanges))
	mux.Handle("POST /v1/spaces/{spaceId}/blobs/presign-upload", wrapSync(defaultSmallBodyBytes, syncHandler.HandlePresignUpload))
	mux.Handle("POST /v1/spaces/{spaceId}/blobs/presign-download", wrapSync(defaultSmallBodyBytes, syncHandler.HandlePresignDownload))
	mux.Handle("POST /v1/spaces/{spaceId}/commits", wrapSync(syncCommitMaxBodyBytes, syncHandler.HandleCommit))

	var handler http.Handler = mux
	handler = withCSRF(opts.Config, handler)
	handler = withAuthRateLimit(opts.Config, newIPRateLimiter(rps, burst), handler)
	handler = withPanicRecovery(logger, handler)
	handler = withCORS(opts.Config, handler)
	handler = withSecurityHeaders(handler)
	handler = withLogging(logger, handler)
	handler = withRequestID(handler)
	return handler
}

package httpapi

import (
	"log/slog"
	"net/http"

	"golang.org/x/time/rate"

	"github.com/mengrru/Spherse/services/cloud/internal/config"
)

type RouterOptions struct {
	Config          *config.Config
	Auth            *AuthHandlers
	ReadinessChecks []ReadinessCheck
	Logger          *slog.Logger
	RateLimitRPS    rate.Limit
	RateLimitBurst  int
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

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", handleHealthz)
	mux.HandleFunc("GET /readyz", handleReadyz(opts.ReadinessChecks))
	mux.HandleFunc("GET /v1/auth/login", opts.Auth.HandleLogin)
	mux.HandleFunc("GET /v1/auth/callback", opts.Auth.HandleCallback)
	mux.HandleFunc("GET /v1/auth/me", opts.Auth.HandleMe)
	mux.HandleFunc("POST /v1/auth/logout", opts.Auth.HandleLogout)

	var handler http.Handler = mux
	handler = withCSRF(opts.Config, handler)
	handler = withAuthRateLimit(opts.Config, newIPRateLimiter(rps, burst), handler)
	handler = withCORS(opts.Config, handler)
	handler = withSecurityHeaders(handler)
	handler = withLogging(logger, handler)
	handler = withRequestID(handler)
	return handler
}

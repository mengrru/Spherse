package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"

	"github.com/mengrru/Spherse/services/cloud/internal/config"
	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
	"github.com/mengrru/Spherse/services/cloud/internal/session"
)

type ctxKey string

const (
	ctxKeyRequestID ctxKey = "request_id"
	ctxKeyIdentity  ctxKey = "auth_identity"
)

type AuthIdentity struct {
	User          session.UserProfile
	AccessToken   string
	SessionIDHash []byte
}

func IdentityFromContext(ctx context.Context) (AuthIdentity, bool) {
	id, ok := ctx.Value(ctxKeyIdentity).(AuthIdentity)
	return id, ok
}

type apiErrorBody struct {
	Error apiErrorDetail `json:"error"`
}

type apiErrorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, apiErrorBody{
		Error: apiErrorDetail{
			Code:    code,
			Message: message,
		},
	})
}

func withRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reqID, err := crypto.RandomBase64URL(12)
		if err != nil {
			reqID = "req-fallback"
		}
		w.Header().Set("X-Request-Id", reqID)
		ctx := context.WithValue(r.Context(), ctxKeyRequestID, reqID)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

func withLogging(logger *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		reqID, _ := r.Context().Value(ctxKeyRequestID).(string)
		logger.Info("http request",
			"request_id", reqID,
			"method", r.Method,
			"path", r.URL.Path,
			"status", rec.status,
			"duration_ms", time.Since(start).Milliseconds(),
		)
	})
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if strings.HasPrefix(r.URL.Path, "/v1/auth/") {
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
		}
		next.ServeHTTP(w, r)
	})
}

func withCORS(cfg *config.Config, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Vary", "Origin")
		origin := r.Header.Get("Origin")
		allowed := cfg.OriginAllowed(origin)
		if allowed {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
		}
		if r.Method == http.MethodOptions {
			w.Header().Add("Vary", "Access-Control-Request-Method")
			w.Header().Add("Vary", "Access-Control-Request-Headers")
			if allowed {
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Spherse-Client")
				w.Header().Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
			w.WriteHeader(http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func withCSRF(cfg *config.Config, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			next.ServeHTTP(w, r)
			return
		}
		origin := r.Header.Get("Origin")
		if !cfg.OriginAllowed(origin) {
			writeError(w, http.StatusForbidden, "csrf_origin_rejected", "Origin is not allowed")
			return
		}
		if r.Header.Get("X-Spherse-Client") != "browser" {
			writeError(w, http.StatusForbidden, "csrf_header_missing", "Missing required client header")
			return
		}
		next.ServeHTTP(w, r)
	})
}

const (
	rateLimitMaxEntries     = 4096
	rateLimitIdleTTL        = 10 * time.Minute
	rateLimitSweepCooldown  = 1 * time.Minute
)

type ipLimiterEntry struct {
	limiter  *rate.Limiter
	lastSeen time.Time
}

type ipRateLimiter struct {
	mu          sync.Mutex
	entries     map[string]*ipLimiterEntry
	r           rate.Limit
	burst       int
	maxEntries  int
	lastCleanup time.Time
}

func newIPRateLimiter(r rate.Limit, burst int) *ipRateLimiter {
	return &ipRateLimiter{
		entries:    make(map[string]*ipLimiterEntry),
		r:          r,
		burst:      burst,
		maxEntries: rateLimitMaxEntries,
	}
}

func (l *ipRateLimiter) allow(ip string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if entry, ok := l.entries[ip]; ok {
		entry.lastSeen = now
		return entry.limiter.Allow()
	}
	if len(l.entries) >= l.maxEntries && now.Sub(l.lastCleanup) >= rateLimitSweepCooldown {
		cutoff := now.Add(-rateLimitIdleTTL)
		for k, v := range l.entries {
			if v.lastSeen.Before(cutoff) {
				delete(l.entries, k)
			}
		}
		l.lastCleanup = now
	}
	if len(l.entries) >= l.maxEntries {
		return false
	}
	entry := &ipLimiterEntry{
		limiter:  rate.NewLimiter(l.r, l.burst),
		lastSeen: now,
	}
	l.entries[ip] = entry
	return entry.limiter.Allow()
}

func clientIP(r *http.Request, cfg *config.Config) string {
	remoteHost := r.RemoteAddr
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil && host != "" {
		remoteHost = host
	}
	remoteAddr, err := netip.ParseAddr(strings.TrimSpace(remoteHost))
	if err != nil {
		return remoteHost
	}
	remoteAddr = remoteAddr.Unmap()
	if cfg == nil || !cfg.IsTrustedProxy(remoteAddr) {
		return remoteAddr.String()
	}
	xff := r.Header.Get("X-Forwarded-For")
	if xff == "" {
		return remoteAddr.String()
	}
	parts := strings.Split(xff, ",")
	for i := len(parts) - 1; i >= 0; i-- {
		candidate := strings.TrimSpace(parts[i])
		if candidate == "" {
			continue
		}
		addr, parseErr := netip.ParseAddr(candidate)
		if parseErr != nil {
			return remoteAddr.String()
		}
		addr = addr.Unmap()
		if !cfg.IsTrustedProxy(addr) {
			return addr.String()
		}
	}
	return remoteAddr.String()
}

func withAuthRateLimit(cfg *config.Config, limiter *ipRateLimiter, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if limiter != nil && strings.HasPrefix(r.URL.Path, "/v1/auth/") {
			if !limiter.allow(clientIP(r, cfg), time.Now()) {
				writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many authentication requests")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (h *AuthHandlers) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rawSID := readCookieValue(r, sessionCookieName)
		res, err := h.sessions.Resolve(r.Context(), rawSID)
		if err != nil {
			if errors.Is(err, context.Canceled) {
				h.logger.Debug("require auth canceled by client")
				return
			}
			if errors.Is(err, session.ErrUpstreamUnavailable) {
				writeError(w, http.StatusServiceUnavailable, "auth_upstream_unavailable", "Authentication service temporarily unavailable")
				return
			}
			h.logger.Error("require auth failed", "err", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Internal server error")
			return
		}
		if res.ClearCookie {
			h.clearSessionCookie(w)
		}
		if !res.Authenticated || res.User == nil {
			writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
			return
		}
		if res.RenewCookie {
			h.setSessionCookie(w, rawSID)
		}
		ctx := context.WithValue(r.Context(), ctxKeyIdentity, AuthIdentity{
			User:          *res.User,
			AccessToken:   res.AccessToken,
			SessionIDHash: res.SessionIDHash,
		})
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

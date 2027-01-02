package httpapi

import (
	"container/list"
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
	"github.com/mengrru/Spherse/services/cloud/internal/reqlog"
	"github.com/mengrru/Spherse/services/cloud/internal/session"
)

type ctxKey string

const (
	ctxKeyIdentity    ctxKey = "auth_identity"
	ctxKeyLLMIdentity ctxKey = "llm_identity"
)

type AuthIdentity struct {
	User          session.UserProfile
	AccessToken   string
	SessionIDHash []byte
}

type LLMIdentity struct {
	UserID        string
	SessionIDHash []byte
}

func IdentityFromContext(ctx context.Context) (AuthIdentity, bool) {
	id, ok := ctx.Value(ctxKeyIdentity).(AuthIdentity)
	return id, ok
}

func LLMIdentityFromContext(ctx context.Context) (LLMIdentity, bool) {
	id, ok := ctx.Value(ctxKeyLLMIdentity).(LLMIdentity)
	return id, ok
}

type apiErrorBody struct {
	Error apiErrorDetail `json:"error"`
}

type apiErrorDetail struct {
	Code    string `json:"code"`
	Type    string `json:"type,omitempty"`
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

func writeAuthError(w http.ResponseWriter, status int, code, errType, message string) {
	writeJSON(w, status, apiErrorBody{
		Error: apiErrorDetail{
			Code:    code,
			Type:    errType,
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
		ctx := reqlog.WithRequestID(r.Context(), reqID)
		ctx = reqlog.WithCFRay(ctx, r.Header.Get("CF-Ray"))
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

func (sr *statusRecorder) WriteHeader(code int) {
	if !sr.wroteHeader {
		sr.status = code
		sr.wroteHeader = true
	}
	sr.ResponseWriter.WriteHeader(code)
}

func (sr *statusRecorder) Write(p []byte) (int, error) {
	if !sr.wroteHeader {
		sr.status = http.StatusOK
		sr.wroteHeader = true
	}
	return sr.ResponseWriter.Write(p)
}

func (sr *statusRecorder) Unwrap() http.ResponseWriter {
	return sr.ResponseWriter
}

func withLogging(logger *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		reqlog.Logger(r.Context(), logger).Info("http request",
			"method", r.Method,
			"path", r.URL.Path,
			"status", rec.status,
			"duration_ms", time.Since(start).Milliseconds(),
		)
	})
}

func withPanicRecovery(logger *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				reqlog.Logger(r.Context(), logger).Error("http handler panic recovered",
					"method", r.Method,
					"path", r.URL.Path,
					"panic", recovered,
				)
				wrote := false
				if sr, ok := w.(*statusRecorder); ok {
					wrote = sr.wroteHeader
				}
				if !wrote {
					writeError(w, http.StatusInternalServerError, "internal_error", "Internal server error")
				}
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'")
		if strings.HasPrefix(r.URL.Path, "/v1/auth/") ||
			strings.HasPrefix(r.URL.Path, "/v1/credits/") ||
			strings.HasPrefix(r.URL.Path, "/v1/llm/") ||
			strings.HasPrefix(r.URL.Path, "/v1/spaces") {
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
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Spherse-Client")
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
		if strings.HasPrefix(r.URL.Path, "/v1/llm/") {
			next.ServeHTTP(w, r)
			return
		}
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

func withMaxBodyBytes(limit int64, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if limit > 0 && r.Body != nil {
			r.Body = http.MaxBytesReader(w, r.Body, limit)
		}
		next.ServeHTTP(w, r)
	})
}

const (
	rateLimitMaxEntries = 4096
)

type ipLimiterEntry struct {
	key      string
	limiter  *rate.Limiter
	lastSeen time.Time
	elem     *list.Element
}

type ipRateLimiter struct {
	mu         sync.Mutex
	entries    map[string]*ipLimiterEntry
	lru        *list.List
	r          rate.Limit
	burst      int
	maxEntries int
}

func newIPRateLimiter(r rate.Limit, burst int) *ipRateLimiter {
	return &ipRateLimiter{
		entries:    make(map[string]*ipLimiterEntry),
		lru:        list.New(),
		r:          r,
		burst:      burst,
		maxEntries: rateLimitMaxEntries,
	}
}

func (l *ipRateLimiter) allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.lru == nil {
		l.lru = list.New()
	}
	if entry, ok := l.entries[key]; ok {
		entry.lastSeen = now
		l.lru.MoveToFront(entry.elem)
		return entry.limiter.AllowN(now, 1)
	}
	for l.maxEntries > 0 && len(l.entries) >= l.maxEntries {
		back := l.lru.Back()
		if back == nil {
			break
		}
		evicted := back.Value.(*ipLimiterEntry)
		l.lru.Remove(back)
		delete(l.entries, evicted.key)
	}
	entry := &ipLimiterEntry{
		key:      key,
		limiter:  rate.NewLimiter(l.r, l.burst),
		lastSeen: now,
	}
	entry.elem = l.lru.PushFront(entry)
	l.entries[key] = entry
	return entry.limiter.AllowN(now, 1)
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
		if limiter != nil && (strings.HasPrefix(r.URL.Path, "/v1/auth/") || strings.HasPrefix(r.URL.Path, "/v1/credits/")) {
			if !limiter.allow(clientIP(r, cfg), time.Now()) {
				writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many requests")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func withLLMRateLimit(cfg *config.Config, ipLimiter *ipRateLimiter, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if ipLimiter != nil {
			if !ipLimiter.allow(clientIP(r, cfg), time.Now()) {
				writeAuthError(w, http.StatusTooManyRequests, "rate_limited", "rate_limit_error", "Too many LLM requests")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func withSyncIPRateLimit(cfg *config.Config, ipLimiter *ipRateLimiter, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if ipLimiter != nil {
			if !ipLimiter.allow(clientIP(r, cfg), time.Now()) {
				writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many sync requests")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func withSyncUserRateLimit(userLimiter *ipRateLimiter, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if userLimiter != nil {
			if identity, ok := IdentityFromContext(r.Context()); ok {
				if !userLimiter.allow(identity.User.ID, time.Now()) {
					writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many sync requests")
					return
				}
			}
		}
		next.ServeHTTP(w, r)
	})
}

func RequireLLMToken(tokens *crypto.LLMTokenManager, userLimiter *ipRateLimiter, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if tokens == nil {
			writeAuthError(w, http.StatusServiceUnavailable, "llm_proxy_disabled", "service_unavailable", "LLM proxy is not configured")
			return
		}
		rawAuth := strings.TrimSpace(r.Header.Get("Authorization"))
		if len(rawAuth) <= len("Bearer ") || !strings.EqualFold(rawAuth[:len("Bearer ")], "Bearer ") {
			writeAuthError(w, http.StatusUnauthorized, "unauthorized", "authentication_error", "Missing or invalid Authorization header")
			return
		}
		tokenString := strings.TrimSpace(rawAuth[len("Bearer "):])
		claims, err := tokens.Verify(tokenString)
		if err != nil {
			code := "invalid_token"
			if errors.Is(err, crypto.ErrExpiredLLMToken) {
				code = "token_expired"
			}
			writeAuthError(w, http.StatusUnauthorized, code, "authentication_error", "Invalid or expired LLM access token")
			return
		}
		if userLimiter != nil && !userLimiter.allow(claims.UserID, time.Now()) {
			writeAuthError(w, http.StatusTooManyRequests, "rate_limited", "rate_limit_error", "Too many LLM requests for this account")
			return
		}
		ctx := context.WithValue(r.Context(), ctxKeyLLMIdentity, LLMIdentity{
			UserID:        claims.UserID,
			SessionIDHash: claims.SessionIDHash,
		})
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (h *AuthHandlers) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rawSID := readCookieValue(r, h.sessionCookieName())
		res, err := h.sessions.Resolve(r.Context(), rawSID)
		if err != nil {
			reqLogger := reqlog.Logger(r.Context(), h.logger)
			if errors.Is(err, context.Canceled) {
				reqLogger.Debug("require auth canceled by client")
				return
			}
			if errors.Is(err, session.ErrUpstreamUnavailable) {
				writeError(w, http.StatusServiceUnavailable, "auth_upstream_unavailable", "Authentication service temporarily unavailable")
				return
			}
			reqLogger.Error("require auth failed", "err", err)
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

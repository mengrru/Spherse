package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/config"
	"github.com/mengrru/Spherse/services/cloud/internal/credits"
	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
	"github.com/mengrru/Spherse/services/cloud/internal/reqlog"
	"github.com/mengrru/Spherse/services/cloud/internal/session"
	"github.com/mengrru/Spherse/services/cloud/internal/supabase"
)

const (
	legacySessionCookieName = "spherse_sid"
	hostSessionCookieName   = "__Host-spherse_sid"
	legacyOAuthTxCookieName = "spherse_oauth_tx"
	hostOAuthTxCookieName   = "__Host-spherse_oauth_tx"
	legacyOAuthTxCookiePath = "/v1/auth/callback"
	oauthTxTTL              = 5 * time.Minute
	oauthCallbackTimeout    = 11 * time.Second
	oauthGrantMaxTimeout    = 2 * time.Second
	oauthGrantMinRemaining  = 500 * time.Millisecond
	sessionMaxAgeSec        = int(session.SessionTTL / time.Second)
)

type OAuthUpstream interface {
	AuthorizeURL(provider, redirectTo, codeChallenge string) string
	ExchangePKCE(ctx context.Context, authCode, codeVerifier string) (*supabase.TokenResponse, error)
}

type SessionService interface {
	Create(ctx context.Context, tokenResp *supabase.TokenResponse, provider, previousRawSID string) (string, session.UserProfile, error)
	Resolve(ctx context.Context, rawSID string) (session.ResolveResult, error)
	Revoke(ctx context.Context, rawSID string) error
}

type CreditsGranter interface {
	EnsureGrant(ctx context.Context, userID string) (credits.Balance, error)
}

type oauthTxPayload struct {
	CodeVerifier string    `json:"v"`
	Provider     string    `json:"p"`
	ReturnTo     string    `json:"r"`
	ExpiresAt    time.Time `json:"e"`
}

type AuthHandlers struct {
	cfg       *config.Config
	upstream  OAuthUpstream
	sessions  SessionService
	llmTokens *crypto.LLMTokenManager
	granter   CreditsGranter
	logger    *slog.Logger
	now       func() time.Time
}

func NewAuthHandlers(cfg *config.Config, upstream OAuthUpstream, sessions SessionService, logger *slog.Logger) *AuthHandlers {
	if logger == nil {
		logger = slog.Default()
	}
	var llmTokens *crypto.LLMTokenManager
	if cfg != nil && cfg.KeyRing != nil {
		llmTokens = crypto.NewLLMTokenManager(cfg.KeyRing, crypto.DefaultLLMTokenTTL)
	}
	return &AuthHandlers{
		cfg:       cfg,
		upstream:  upstream,
		sessions:  sessions,
		llmTokens: llmTokens,
		logger:    logger,
		now:       time.Now,
	}
}

func (h *AuthHandlers) WithCreditsGranter(g CreditsGranter) *AuthHandlers {
	h.granter = g
	return h
}

func (h *AuthHandlers) WithLLMTokenManager(m *crypto.LLMTokenManager) *AuthHandlers {
	h.llmTokens = m
	return h
}

func (h *AuthHandlers) sessionCookieName() string {
	if h.cfg != nil && h.cfg.SecureCookies() {
		return hostSessionCookieName
	}
	return legacySessionCookieName
}

func (h *AuthHandlers) oauthTxCookieNameAndPath() (string, string) {
	if h.cfg != nil && h.cfg.SecureCookies() {
		return hostOAuthTxCookieName, "/"
	}
	return legacyOAuthTxCookieName, legacyOAuthTxCookiePath
}

func (h *AuthHandlers) HandleLogin(w http.ResponseWriter, r *http.Request) {
	provider := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("provider")))
	if provider != "github" {
		writeError(w, http.StatusBadRequest, "unsupported_provider", "Only github provider is currently supported")
		return
	}

	returnURL, err := h.cfg.ValidateReturnTo(r.URL.Query().Get("return_to"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_return_to", err.Error())
		return
	}

	reqLogger := reqlog.Logger(r.Context(), h.logger)
	verifier, err := crypto.RandomBase64URL(32)
	if err != nil {
		reqLogger.Error("generate pkce verifier failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Failed to start login")
		return
	}
	challenge := crypto.PKCEChallengeS256(verifier)

	txBytes, err := json.Marshal(oauthTxPayload{
		CodeVerifier: verifier,
		Provider:     provider,
		ReturnTo:     returnURL.String(),
		ExpiresAt:    h.now().Add(oauthTxTTL),
	})
	if err != nil {
		reqLogger.Error("marshal oauth tx failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Failed to start login")
		return
	}
	encrypted, err := h.cfg.KeyRing.Encrypt("oauth_tx", "", txBytes)
	if err != nil {
		reqLogger.Error("encrypt oauth tx failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Failed to start login")
		return
	}

	h.setOAuthTxCookie(w, base64.RawURLEncoding.EncodeToString(encrypted))
	authorizeURL := h.upstream.AuthorizeURL(provider, h.cfg.CallbackURL(), challenge)
	http.Redirect(w, r, authorizeURL, http.StatusFound)
}

func (h *AuthHandlers) HandleCallback(w http.ResponseWriter, r *http.Request) {
	h.clearOAuthTxCookie(w)

	txCookieName, _ := h.oauthTxCookieNameAndPath()
	rawTx := readCookieValue(r, txCookieName)
	tx, ok := h.decryptOAuthTx(rawTx)
	if !ok {
		http.Redirect(w, r, config.AppendQuery(h.cfg.DefaultReturnTo, "auth_error", "session_expired"), http.StatusFound)
		return
	}

	returnURL, err := h.cfg.ValidateReturnTo(tx.ReturnTo)
	if err != nil {
		http.Redirect(w, r, config.AppendQuery(h.cfg.DefaultReturnTo, "auth_error", "oauth_failed"), http.StatusFound)
		return
	}

	if errCode := strings.TrimSpace(r.URL.Query().Get("error")); errCode != "" {
		mapped := "oauth_failed"
		if strings.EqualFold(errCode, "access_denied") {
			mapped = "cancelled"
		}
		http.Redirect(w, r, config.AppendQuery(returnURL, "auth_error", mapped), http.StatusFound)
		return
	}

	authCode := strings.TrimSpace(r.URL.Query().Get("code"))
	if authCode == "" {
		http.Redirect(w, r, config.AppendQuery(returnURL, "auth_error", "oauth_failed"), http.StatusFound)
		return
	}

	reqLogger := reqlog.Logger(r.Context(), h.logger)
	cbCtx, cbCancel := context.WithTimeout(r.Context(), oauthCallbackTimeout)
	defer cbCancel()

	tokenResp, err := h.upstream.ExchangePKCE(cbCtx, authCode, tx.CodeVerifier)
	if err != nil {
		reqLogger.Error("pkce code exchange failed", "err", err)
		errCode := "oauth_failed"
		if isUpstreamTimeout(err) {
			errCode = "upstream_timeout"
		}
		http.Redirect(w, r, config.AppendQuery(returnURL, "auth_error", errCode), http.StatusFound)
		return
	}

	prevSID := readCookieValue(r, h.sessionCookieName())
	rawSID, profile, err := h.sessions.Create(cbCtx, tokenResp, tx.Provider, prevSID)
	if err != nil {
		reqLogger.Error("create session failed", "err", err)
		errCode := "oauth_failed"
		if isUpstreamTimeout(err) {
			errCode = "upstream_timeout"
		}
		http.Redirect(w, r, config.AppendQuery(returnURL, "auth_error", errCode), http.StatusFound)
		return
	}

	if h.granter != nil && profile.ID != "" {
		grantTimeout := oauthGrantMaxTimeout
		if deadline, hasDeadline := cbCtx.Deadline(); hasDeadline {
			remaining := time.Until(deadline)
			if remaining < grantTimeout {
				grantTimeout = remaining
			}
		}
		if grantTimeout >= oauthGrantMinRemaining {
			grantCtx, cancel := context.WithTimeout(r.Context(), grantTimeout)
			if _, grantErr := h.granter.EnsureGrant(grantCtx, profile.ID); grantErr != nil {
				reqLogger.Warn("best-effort signup credit grant failed during callback", "user_id", profile.ID, "err", grantErr)
			}
			cancel()
		}
	}

	h.setSessionCookie(w, rawSID)
	http.Redirect(w, r, config.AppendQuery(returnURL, "auth", "signed_in"), http.StatusFound)
}

type meResponse struct {
	Authenticated bool                 `json:"authenticated"`
	User          *session.UserProfile `json:"user,omitempty"`
}

func (h *AuthHandlers) HandleMe(w http.ResponseWriter, r *http.Request) {
	rawSID := readCookieValue(r, h.sessionCookieName())
	res, err := h.sessions.Resolve(r.Context(), rawSID)
	if err != nil {
		reqLogger := reqlog.Logger(r.Context(), h.logger)
		if errors.Is(err, context.Canceled) {
			reqLogger.Debug("resolve session canceled by client")
			return
		}
		if errors.Is(err, session.ErrUpstreamUnavailable) {
			writeError(w, http.StatusServiceUnavailable, "auth_upstream_unavailable", "Authentication service temporarily unavailable")
			return
		}
		reqLogger.Error("resolve session failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Internal server error")
		return
	}
	if res.ClearCookie {
		h.clearSessionCookie(w)
	}
	if !res.Authenticated || res.User == nil {
		writeJSON(w, http.StatusOK, meResponse{Authenticated: false})
		return
	}
	if res.RenewCookie {
		h.setSessionCookie(w, rawSID)
	}
	writeJSON(w, http.StatusOK, meResponse{
		Authenticated: true,
		User:          res.User,
	})
}

func (h *AuthHandlers) HandleLogout(w http.ResponseWriter, r *http.Request) {
	rawSID := readCookieValue(r, h.sessionCookieName())
	if err := h.sessions.Revoke(r.Context(), rawSID); err != nil {
		reqlog.Logger(r.Context(), h.logger).Error("logout revoke failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Failed to sign out")
		return
	}
	h.clearSessionCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

type llmTokenResponse struct {
	Token     string `json:"token"`
	ExpiresAt string `json:"expiresAt"`
}

func (h *AuthHandlers) HandleLLMToken(w http.ResponseWriter, r *http.Request) {
	if h.llmTokens == nil {
		writeError(w, http.StatusServiceUnavailable, "llm_token_unavailable", "LLM token issuer is not configured")
		return
	}
	id, ok := IdentityFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
		return
	}
	reqLogger := reqlog.Logger(r.Context(), h.logger)
	if h.granter != nil {
		if _, err := h.granter.EnsureGrant(r.Context(), id.User.ID); err != nil {
			reqLogger.Warn("best-effort signup credit grant failed during llm-token", "user_id", id.User.ID, "err", err)
		}
	}
	token, expiresAt, err := h.llmTokens.Issue(id.User.ID, id.SessionIDHash)
	if err != nil {
		reqLogger.Error("issue llm token failed", "user_id", id.User.ID, "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Failed to issue LLM token")
		return
	}
	writeJSON(w, http.StatusOK, llmTokenResponse{
		Token:     token,
		ExpiresAt: expiresAt.UTC().Format(time.RFC3339),
	})
}

func (h *AuthHandlers) decryptOAuthTx(raw string) (*oauthTxPayload, bool) {
	if raw == "" {
		return nil, false
	}
	cipherBytes, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return nil, false
	}
	plain, err := h.cfg.KeyRing.Decrypt("oauth_tx", "", cipherBytes)
	if err != nil {
		return nil, false
	}
	var payload oauthTxPayload
	if err := json.Unmarshal(plain, &payload); err != nil {
		return nil, false
	}
	if payload.CodeVerifier == "" || payload.Provider == "" || !payload.ExpiresAt.After(h.now()) {
		return nil, false
	}
	return &payload, true
}

func (h *AuthHandlers) setSessionCookie(w http.ResponseWriter, rawSID string) {
	http.SetCookie(w, &http.Cookie{
		Name:     h.sessionCookieName(),
		Value:    rawSID,
		Path:     "/",
		MaxAge:   sessionMaxAgeSec,
		HttpOnly: true,
		Secure:   h.cfg.SecureCookies(),
		SameSite: http.SameSiteLaxMode,
	})
}

func (h *AuthHandlers) clearSessionCookie(w http.ResponseWriter) {
	name := h.sessionCookieName()
	http.SetCookie(w, &http.Cookie{
		Name:     name,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
		HttpOnly: true,
		Secure:   h.cfg.SecureCookies(),
		SameSite: http.SameSiteLaxMode,
	})
	if name != legacySessionCookieName {
		http.SetCookie(w, &http.Cookie{
			Name:     legacySessionCookieName,
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			Expires:  time.Unix(0, 0),
			HttpOnly: true,
			Secure:   h.cfg.SecureCookies(),
			SameSite: http.SameSiteLaxMode,
		})
	}
}

func (h *AuthHandlers) setOAuthTxCookie(w http.ResponseWriter, encoded string) {
	name, path := h.oauthTxCookieNameAndPath()
	http.SetCookie(w, &http.Cookie{
		Name:     name,
		Value:    encoded,
		Path:     path,
		MaxAge:   int(oauthTxTTL / time.Second),
		HttpOnly: true,
		Secure:   h.cfg.SecureCookies(),
		SameSite: http.SameSiteLaxMode,
	})
}

func (h *AuthHandlers) clearOAuthTxCookie(w http.ResponseWriter) {
	name, path := h.oauthTxCookieNameAndPath()
	http.SetCookie(w, &http.Cookie{
		Name:     name,
		Value:    "",
		Path:     path,
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
		HttpOnly: true,
		Secure:   h.cfg.SecureCookies(),
		SameSite: http.SameSiteLaxMode,
	})
}

func isUpstreamTimeout(err error) bool {
	if err == nil || errors.Is(err, context.Canceled) {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

func readCookieValue(r *http.Request, name string) string {
	cookie, err := r.Cookie(name)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(cookie.Value)
}

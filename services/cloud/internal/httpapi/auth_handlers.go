package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/config"
	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
	"github.com/mengrru/Spherse/services/cloud/internal/session"
	"github.com/mengrru/Spherse/services/cloud/internal/supabase"
)

const (
	sessionCookieName = "spherse_sid"
	oauthTxCookieName = "spherse_oauth_tx"
	oauthTxCookiePath = "/v1/auth/callback"
	oauthTxTTL        = 5 * time.Minute
	sessionMaxAgeSec  = int(session.SessionTTL / time.Second)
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

type oauthTxPayload struct {
	CodeVerifier string    `json:"v"`
	Provider     string    `json:"p"`
	ReturnTo     string    `json:"r"`
	ExpiresAt    time.Time `json:"e"`
}

type AuthHandlers struct {
	cfg      *config.Config
	upstream OAuthUpstream
	sessions SessionService
	logger   *slog.Logger
	now      func() time.Time
}

func NewAuthHandlers(cfg *config.Config, upstream OAuthUpstream, sessions SessionService, logger *slog.Logger) *AuthHandlers {
	if logger == nil {
		logger = slog.Default()
	}
	return &AuthHandlers{
		cfg:      cfg,
		upstream: upstream,
		sessions: sessions,
		logger:   logger,
		now:      time.Now,
	}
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

	verifier, err := crypto.RandomBase64URL(32)
	if err != nil {
		h.logger.Error("generate pkce verifier failed", "err", err)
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
		h.logger.Error("marshal oauth tx failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Failed to start login")
		return
	}
	encrypted, err := h.cfg.KeyRing.Encrypt("oauth_tx", "", txBytes)
	if err != nil {
		h.logger.Error("encrypt oauth tx failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Failed to start login")
		return
	}

	h.setOAuthTxCookie(w, base64.RawURLEncoding.EncodeToString(encrypted))
	authorizeURL := h.upstream.AuthorizeURL(provider, h.cfg.CallbackURL(), challenge)
	http.Redirect(w, r, authorizeURL, http.StatusFound)
}

func (h *AuthHandlers) HandleCallback(w http.ResponseWriter, r *http.Request) {
	h.clearOAuthTxCookie(w)

	rawTx := readCookieValue(r, oauthTxCookieName)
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

	tokenResp, err := h.upstream.ExchangePKCE(r.Context(), authCode, tx.CodeVerifier)
	if err != nil {
		h.logger.Error("pkce code exchange failed", "err", err)
		http.Redirect(w, r, config.AppendQuery(returnURL, "auth_error", "oauth_failed"), http.StatusFound)
		return
	}

	prevSID := readCookieValue(r, sessionCookieName)
	rawSID, _, err := h.sessions.Create(r.Context(), tokenResp, tx.Provider, prevSID)
	if err != nil {
		h.logger.Error("create session failed", "err", err)
		http.Redirect(w, r, config.AppendQuery(returnURL, "auth_error", "oauth_failed"), http.StatusFound)
		return
	}

	h.setSessionCookie(w, rawSID)
	http.Redirect(w, r, config.AppendQuery(returnURL, "auth", "signed_in"), http.StatusFound)
}

type meResponse struct {
	Authenticated bool                 `json:"authenticated"`
	User          *session.UserProfile `json:"user,omitempty"`
}

func (h *AuthHandlers) HandleMe(w http.ResponseWriter, r *http.Request) {
	rawSID := readCookieValue(r, sessionCookieName)
	res, err := h.sessions.Resolve(r.Context(), rawSID)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			h.logger.Debug("resolve session canceled by client")
			return
		}
		if errors.Is(err, session.ErrUpstreamUnavailable) {
			writeError(w, http.StatusServiceUnavailable, "auth_upstream_unavailable", "Authentication service temporarily unavailable")
			return
		}
		h.logger.Error("resolve session failed", "err", err)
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
	rawSID := readCookieValue(r, sessionCookieName)
	if err := h.sessions.Revoke(r.Context(), rawSID); err != nil {
		h.logger.Error("logout revoke failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Failed to sign out")
		return
	}
	h.clearSessionCookie(w)
	w.WriteHeader(http.StatusNoContent)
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
		Name:     sessionCookieName,
		Value:    rawSID,
		Path:     "/",
		MaxAge:   sessionMaxAgeSec,
		HttpOnly: true,
		Secure:   h.cfg.SecureCookies(),
		SameSite: http.SameSiteLaxMode,
	})
}

func (h *AuthHandlers) clearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
		HttpOnly: true,
		Secure:   h.cfg.SecureCookies(),
		SameSite: http.SameSiteLaxMode,
	})
}

func (h *AuthHandlers) setOAuthTxCookie(w http.ResponseWriter, encoded string) {
	http.SetCookie(w, &http.Cookie{
		Name:     oauthTxCookieName,
		Value:    encoded,
		Path:     oauthTxCookiePath,
		MaxAge:   int(oauthTxTTL / time.Second),
		HttpOnly: true,
		Secure:   h.cfg.SecureCookies(),
		SameSite: http.SameSiteLaxMode,
	})
}

func (h *AuthHandlers) clearOAuthTxCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     oauthTxCookieName,
		Value:    "",
		Path:     oauthTxCookiePath,
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
		HttpOnly: true,
		Secure:   h.cfg.SecureCookies(),
		SameSite: http.SameSiteLaxMode,
	})
}

func readCookieValue(r *http.Request, name string) string {
	cookie, err := r.Cookie(name)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(cookie.Value)
}

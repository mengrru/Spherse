package supabase

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	maxErrorBodyBytes = 16 << 10
	maxDrainBodyBytes = 64 << 10
)

func NewPooledTransport() *http.Transport {
	base, ok := http.DefaultTransport.(*http.Transport)
	if ok && base != nil {
		cloned := base.Clone()
		cloned.MaxIdleConns = 100
		cloned.MaxIdleConnsPerHost = 32
		cloned.IdleConnTimeout = 90 * time.Second
		cloned.TLSHandshakeTimeout = 10 * time.Second
		cloned.ForceAttemptHTTP2 = true
		return cloned
	}
	return &http.Transport{
		MaxIdleConns:        100,
		MaxIdleConnsPerHost: 32,
		IdleConnTimeout:     90 * time.Second,
		TLSHandshakeTimeout: 10 * time.Second,
		ForceAttemptHTTP2:   true,
	}
}

func ForbidRedirects(_ *http.Request, _ []*http.Request) error {
	return errors.New("redirects are not allowed")
}

func NewPooledHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout:       timeout,
		Transport:     NewPooledTransport(),
		CheckRedirect: ForbidRedirects,
	}
}

type UserMetadata struct {
	FullName  string `json:"full_name"`
	Name      string `json:"name"`
	UserName  string `json:"user_name"`
	AvatarURL string `json:"avatar_url"`
}

type User struct {
	ID           string       `json:"id"`
	Email        string       `json:"email"`
	UserMetadata UserMetadata `json:"user_metadata"`
}

type TokenResponse struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int64  `json:"expires_in"`
	User         User   `json:"user"`
}

type AuthError struct {
	StatusCode int
	ErrorCode  string
	Message    string
}

func (e *AuthError) Error() string {
	return fmt.Sprintf("supabase auth error (status=%d code=%q): %s", e.StatusCode, e.ErrorCode, e.Message)
}

func (e *AuthError) IsTokenInvalid() bool {
	if e == nil {
		return false
	}
	if e.StatusCode != http.StatusBadRequest && e.StatusCode != http.StatusUnauthorized && e.StatusCode != http.StatusForbidden {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(e.ErrorCode)) {
	case "refresh_token_not_found",
		"refresh_token_already_used",
		"invalid_grant",
		"session_not_found",
		"session_expired",
		"user_banned":
		return true
	default:
		return false
	}
}

type Client struct {
	baseURL        string
	publishableKey string
	httpClient     *http.Client
}

func NewClient(baseURL, publishableKey string, httpClient *http.Client) *Client {
	if httpClient == nil {
		httpClient = NewPooledHTTPClient(10 * time.Second)
	} else if httpClient.CheckRedirect == nil {
		cloned := *httpClient
		cloned.CheckRedirect = ForbidRedirects
		httpClient = &cloned
	}
	return &Client{
		baseURL:        strings.TrimRight(baseURL, "/"),
		publishableKey: publishableKey,
		httpClient:     httpClient,
	}
}

func (c *Client) AuthorizeURL(provider, redirectTo, codeChallenge string) string {
	q := url.Values{}
	q.Set("provider", provider)
	q.Set("redirect_to", redirectTo)
	q.Set("code_challenge", codeChallenge)
	q.Set("code_challenge_method", "s256")
	return c.baseURL + "/auth/v1/authorize?" + q.Encode()
}

func (c *Client) ExchangePKCE(ctx context.Context, authCode, codeVerifier string) (*TokenResponse, error) {
	payload := map[string]string{
		"auth_code":     authCode,
		"code_verifier": codeVerifier,
	}
	return c.postToken(ctx, "pkce", payload)
}

func (c *Client) RefreshToken(ctx context.Context, refreshToken string) (*TokenResponse, error) {
	payload := map[string]string{
		"refresh_token": refreshToken,
	}
	return c.postToken(ctx, "refresh_token", payload)
}

func (c *Client) Logout(ctx context.Context, accessToken string) error {
	endpoint := c.baseURL + "/auth/v1/logout?scope=local"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, nil)
	if err != nil {
		return fmt.Errorf("build logout request: %w", err)
	}
	req.Header.Set("apikey", c.publishableKey)
	req.Header.Set("Authorization", "Bearer "+accessToken)
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("call supabase logout: %w", err)
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxDrainBodyBytes))
		_ = resp.Body.Close()
	}()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return nil
	}
	return parseAuthError(resp)
}

func (c *Client) postToken(ctx context.Context, grantType string, payload map[string]string) (*TokenResponse, error) {
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal token payload: %w", err)
	}
	endpoint := c.baseURL + "/auth/v1/token?grant_type=" + url.QueryEscape(grantType)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, fmt.Errorf("build token request: %w", err)
	}
	req.Header.Set("apikey", c.publishableKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("call supabase token endpoint: %w", err)
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxDrainBodyBytes))
		_ = resp.Body.Close()
	}()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, parseAuthError(resp)
	}

	var result TokenResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&result); err != nil {
		return nil, fmt.Errorf("decode token response: %w", err)
	}
	if result.AccessToken == "" || result.RefreshToken == "" || result.User.ID == "" {
		return nil, errors.New("incomplete token response from supabase")
	}
	return &result, nil
}

type goTrueErrorPayload struct {
	ErrorCode        string `json:"error_code"`
	Error            string `json:"error"`
	Message          string `json:"msg"`
	ErrorDescription string `json:"error_description"`
	AltMessage       string `json:"message"`
}

func parseAuthError(resp *http.Response) error {
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, maxErrorBodyBytes))
	var parsed goTrueErrorPayload
	_ = json.Unmarshal(raw, &parsed)
	code := firstNonEmpty(parsed.ErrorCode, parsed.Error)
	msg := firstNonEmpty(parsed.Message, parsed.ErrorDescription, parsed.AltMessage, strings.TrimSpace(string(raw)), resp.Status)
	return &AuthError{
		StatusCode: resp.StatusCode,
		ErrorCode:  code,
		Message:    msg,
	}
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

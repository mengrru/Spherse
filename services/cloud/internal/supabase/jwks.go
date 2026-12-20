package supabase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/MicahParks/jwkset"
	"github.com/MicahParks/keyfunc/v3"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/time/rate"
)

var (
	ErrJWKSUnavailable = errors.New("jwks unavailable")
	ErrUnknownKID      = errors.New("unknown jwks kid")
)

type VerifiedClaims struct {
	Subject   string
	ExpiresAt time.Time
	Role      string
}

type TokenVerifier interface {
	Verify(ctx context.Context, tokenString string) (*VerifiedClaims, error)
	Ready(ctx context.Context) error
}

type jwtClaims struct {
	Role string `json:"role"`
	jwt.RegisteredClaims
}

type jwksHealthTracker struct {
	base            http.RoundTripper
	lastSuccessNano atomic.Int64
	lastErrNano     atomic.Int64
}

func (t *jwksHealthTracker) RoundTrip(req *http.Request) (*http.Response, error) {
	rt := t.base
	if rt == nil {
		rt = http.DefaultTransport
	}
	resp, err := rt.RoundTrip(req)
	now := time.Now().UnixNano()
	if err != nil {
		t.lastErrNano.Store(now)
		return nil, err
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		t.lastSuccessNano.Store(now)
	} else {
		t.lastErrNano.Store(now)
	}
	return resp, nil
}

func (t *jwksHealthTracker) healthySince(startNano int64) bool {
	if t == nil {
		return true
	}
	lastErr := t.lastErrNano.Load()
	lastSuccess := t.lastSuccessNano.Load()
	if lastErr >= startNano {
		return false
	}
	return lastSuccess > 0 && lastSuccess >= lastErr
}

type JWKSVerifier struct {
	issuer string
	kf     keyfunc.Keyfunc
	health *jwksHealthTracker
}

func NewJWKSVerifier(ctx context.Context, supabaseURL string, httpClient *http.Client) (*JWKSVerifier, error) {
	base := strings.TrimRight(supabaseURL, "/")
	jwksURL := base + "/auth/v1/.well-known/jwks.json"
	if httpClient == nil {
		httpClient = NewPooledHTTPClient(10 * time.Second)
	}
	tracker := &jwksHealthTracker{base: httpClient.Transport}
	wrappedClient := *httpClient
	wrappedClient.Transport = tracker
	if wrappedClient.CheckRedirect == nil {
		wrappedClient.CheckRedirect = ForbidRedirects
	}
	override := keyfunc.Override{
		Client:            &wrappedClient,
		HTTPTimeout:       5 * time.Second,
		RefreshInterval:   15 * time.Minute,
		RateLimitWaitMax:  2 * time.Second,
		RefreshUnknownKID: rate.NewLimiter(rate.Every(10*time.Second), 2),
	}
	kf, err := keyfunc.NewDefaultOverrideCtx(ctx, []string{jwksURL}, override)
	if err != nil {
		return nil, fmt.Errorf("init jwks keyfunc from %s: %w", jwksURL, err)
	}
	return &JWKSVerifier{
		issuer: base + "/auth/v1",
		kf:     kf,
		health: tracker,
	}, nil
}

func NewStaticJWKSVerifier(supabaseURL string, rawJWKS json.RawMessage) (*JWKSVerifier, error) {
	kf, err := keyfunc.NewJWKSetJSON(rawJWKS)
	if err != nil {
		return nil, fmt.Errorf("init static jwks: %w", err)
	}
	return &JWKSVerifier{
		issuer: strings.TrimRight(supabaseURL, "/") + "/auth/v1",
		kf:     kf,
	}, nil
}

func (v *JWKSVerifier) Verify(ctx context.Context, tokenString string) (*VerifiedClaims, error) {
	if v == nil || v.kf == nil {
		return nil, fmt.Errorf("%w: verifier not initialized", ErrJWKSUnavailable)
	}
	verifyStart := time.Now().UnixNano()
	claims := &jwtClaims{}
	token, err := jwt.ParseWithClaims(
		tokenString,
		claims,
		v.kf.KeyfuncCtx(ctx),
		jwt.WithValidMethods([]string{"ES256", "RS256"}),
		jwt.WithIssuer(v.issuer),
		jwt.WithAudience("authenticated"),
		jwt.WithLeeway(30*time.Second),
		jwt.WithExpirationRequired(),
	)
	if err != nil {
		if errors.Is(err, jwkset.ErrKeyNotFound) && v.health.healthySince(verifyStart) {
			return nil, fmt.Errorf("%w: %v", ErrUnknownKID, err)
		}
		if errors.Is(err, keyfunc.ErrKeyfunc) || errors.Is(err, context.DeadlineExceeded) {
			if errors.Is(ctx.Err(), context.DeadlineExceeded) && !errors.Is(err, context.DeadlineExceeded) {
				return nil, fmt.Errorf("%w: %w: %w", ErrJWKSUnavailable, ctx.Err(), err)
			}
			return nil, fmt.Errorf("%w: %w", ErrJWKSUnavailable, err)
		}
		return nil, err
	}
	if !token.Valid {
		return nil, errors.New("token is invalid")
	}
	if strings.TrimSpace(claims.Subject) == "" {
		return nil, errors.New("token subject is empty")
	}
	if claims.ExpiresAt == nil {
		return nil, errors.New("token exp is missing")
	}
	return &VerifiedClaims{
		Subject:   claims.Subject,
		ExpiresAt: claims.ExpiresAt.Time,
		Role:      claims.Role,
	}, nil
}

func (v *JWKSVerifier) Ready(ctx context.Context) error {
	if v == nil || v.kf == nil {
		return errors.New("jwks verifier not initialized")
	}
	raw, err := v.kf.Storage().Marshal(ctx)
	if err != nil {
		return fmt.Errorf("read jwks storage: %w", err)
	}
	if len(raw.Keys) == 0 {
		return errors.New("jwks key set is empty")
	}
	return nil
}

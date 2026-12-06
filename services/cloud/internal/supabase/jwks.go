package supabase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/MicahParks/keyfunc/v3"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/time/rate"
)

var ErrJWKSUnavailable = errors.New("jwks unavailable")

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

type JWKSVerifier struct {
	issuer string
	kf     keyfunc.Keyfunc
}

func NewJWKSVerifier(ctx context.Context, supabaseURL string, httpClient *http.Client) (*JWKSVerifier, error) {
	base := strings.TrimRight(supabaseURL, "/")
	jwksURL := base + "/auth/v1/.well-known/jwks.json"
	override := keyfunc.Override{
		Client:            httpClient,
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
		if errors.Is(err, keyfunc.ErrKeyfunc) || errors.Is(err, context.DeadlineExceeded) {
			return nil, fmt.Errorf("%w: %v", ErrJWKSUnavailable, err)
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

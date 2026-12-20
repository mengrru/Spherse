package supabase

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func makeES256KeyAndJWK(t *testing.T, kid string) (*ecdsa.PrivateKey, map[string]any) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate ecdsa key: %v", err)
	}
	pubBytes, err := priv.PublicKey.Bytes()
	if err != nil {
		t.Fatalf("encode ecdsa public key: %v", err)
	}
	if len(pubBytes) != 65 || pubBytes[0] != 0x04 {
		t.Fatalf("unexpected uncompressed P-256 public key length: %d", len(pubBytes))
	}
	jwk := map[string]any{
		"kty": "EC",
		"crv": "P-256",
		"alg": "ES256",
		"use": "sig",
		"kid": kid,
		"x":   base64.RawURLEncoding.EncodeToString(pubBytes[1:33]),
		"y":   base64.RawURLEncoding.EncodeToString(pubBytes[33:65]),
	}
	return priv, jwk
}

func signTestJWT(t *testing.T, priv *ecdsa.PrivateKey, kid, issuer, sub string, exp time.Time) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodES256, jwtClaims{
		Role: "authenticated",
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    issuer,
			Subject:   sub,
			Audience:  jwt.ClaimStrings{"authenticated"},
			ExpiresAt: jwt.NewNumericDate(exp),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
		},
	})
	tok.Header["kid"] = kid
	signed, err := tok.SignedString(priv)
	if err != nil {
		t.Fatalf("sign jwt: %v", err)
	}
	return signed
}

func TestClientAuthorizeURLHasNoCustomState(t *testing.T) {
	c := NewClient("https://example.supabase.co", "sb_publishable_123", nil)
	got := c.AuthorizeURL("github", "https://api-dev.spherse.mengru.work/v1/auth/callback", "challenge-xyz")
	if strings.Contains(got, "state=") {
		t.Fatalf("authorize url must not include custom state param: %s", got)
	}
	if !strings.Contains(got, "code_challenge=challenge-xyz") || !strings.Contains(got, "code_challenge_method=s256") {
		t.Fatalf("missing pkce params: %s", got)
	}
}

func TestClientExchangeRefreshAndErrorClassification(t *testing.T) {
	var mode atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("apikey") != "sb_publishable_test" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"message":"Invalid API key"}`))
			return
		}
		switch r.URL.Path {
		case "/auth/v1/token":
			switch mode.Load() {
			case 0:
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"access_token":"at-1","refresh_token":"rt-1","expires_in":3600,"user":{"id":"u-1","email":"a@b.com"}}`))
			case 1:
				w.WriteHeader(http.StatusBadRequest)
				_, _ = w.Write([]byte(`{"error_code":"refresh_token_already_used","msg":"Already used"}`))
			case 2:
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = w.Write([]byte(`{"message":"Invalid API key"}`))
			case 3:
				w.WriteHeader(http.StatusTooManyRequests)
				_, _ = w.Write([]byte(`{"error_code":"over_request_rate_limit","msg":"Rate limited"}`))
			case 4:
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = w.Write([]byte(`internal error`))
			}
		case "/auth/v1/logout":
			if r.URL.Query().Get("scope") != "local" {
				t.Errorf("expected scope=local, got %q", r.URL.Query().Get("scope"))
			}
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := NewClient(srv.URL, "sb_publishable_test", srv.Client())
	ctx := context.Background()

	res, err := client.ExchangePKCE(ctx, "code-1", "verifier-1")
	if err != nil || res.AccessToken != "at-1" || res.User.ID != "u-1" {
		t.Fatalf("unexpected pkce result: %+v err=%v", res, err)
	}

	mode.Store(1)
	_, err = client.RefreshToken(ctx, "rt-1")
	var authErr *AuthError
	if !errors.As(err, &authErr) || !authErr.IsTokenInvalid() {
		t.Fatalf("expected refresh_token_already_used to be IsTokenInvalid=true, got %v", err)
	}

	for _, m := range []int32{2, 3, 4} {
		mode.Store(m)
		_, err = client.RefreshToken(ctx, "rt-1")
		var ae *AuthError
		if !errors.As(err, &ae) || ae.IsTokenInvalid() {
			t.Fatalf("mode %d must NOT classify as IsTokenInvalid, got %v", m, err)
		}
	}

	if err := client.Logout(ctx, "at-1"); err != nil {
		t.Fatalf("logout failed: %v", err)
	}
}

func TestJWKSVerifierAndAlgDowngradeRejection(t *testing.T) {
	priv1, jwk1 := makeES256KeyAndJWK(t, "kid-1")
	priv2, jwk2 := makeES256KeyAndJWK(t, "kid-2")

	var rotated atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		keys := []map[string]any{jwk1}
		if rotated.Load() {
			keys = append(keys, jwk2)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": keys})
	}))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	verifier, err := NewJWKSVerifier(ctx, srv.URL, srv.Client())
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}
	if err := verifier.Ready(ctx); err != nil {
		t.Fatalf("verifier should be ready: %v", err)
	}

	issuer := srv.URL + "/auth/v1"
	validJWT := signTestJWT(t, priv1, "kid-1", issuer, "user-123", time.Now().Add(10*time.Minute))
	claims, err := verifier.Verify(ctx, validJWT)
	if err != nil || claims.Subject != "user-123" {
		t.Fatalf("verify valid jwt failed: claims=%+v err=%v", claims, err)
	}

	hsTok := jwt.NewWithClaims(jwt.SigningMethodHS256, jwtClaims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    issuer,
			Subject:   "user-123",
			Audience:  jwt.ClaimStrings{"authenticated"},
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(10 * time.Minute)),
		},
	})
	hsSigned, _ := hsTok.SignedString([]byte("secret"))
	if _, err := verifier.Verify(ctx, hsSigned); err == nil {
		t.Fatal("expected HS256 downgrade token to be rejected")
	}

	expiredJWT := signTestJWT(t, priv1, "kid-1", issuer, "user-123", time.Now().Add(-2*time.Minute))
	if _, err := verifier.Verify(ctx, expiredJWT); !errors.Is(err, jwt.ErrTokenExpired) {
		t.Fatalf("expected ErrTokenExpired, got %v", err)
	}

	rotated.Store(true)
	rotatedJWT := signTestJWT(t, priv2, "kid-2", issuer, "user-456", time.Now().Add(10*time.Minute))
	claims2, err := verifier.Verify(ctx, rotatedJWT)
	if err != nil || claims2.Subject != "user-456" {
		t.Fatalf("verify rotated kid jwt failed: claims=%+v err=%v", claims2, err)
	}

	unknownKIDJWT := signTestJWT(t, priv2, "kid-missing", issuer, "user-456", time.Now().Add(10*time.Minute))
	if _, err := verifier.Verify(ctx, unknownKIDJWT); !errors.Is(err, ErrUnknownKID) {
		t.Fatalf("expected ErrUnknownKID for retired/unknown kid when jwks is healthy, got %v", err)
	}
}

func TestJWKSVerifierReturnsUnavailableWhenRefreshFails(t *testing.T) {
	priv1, jwk1 := makeES256KeyAndJWK(t, "kid-1")
	priv2, _ := makeES256KeyAndJWK(t, "kid-2")

	var failJWKS atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failJWKS.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]any{jwk1}})
	}))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	verifier, err := NewJWKSVerifier(ctx, srv.URL, srv.Client())
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}
	_ = priv1
	failJWKS.Store(true)
	unknownKIDJWT := signTestJWT(t, priv2, "kid-2", srv.URL+"/auth/v1", "user-456", time.Now().Add(10*time.Minute))
	if _, err := verifier.Verify(ctx, unknownKIDJWT); !errors.Is(err, ErrJWKSUnavailable) {
		t.Fatalf("expected ErrJWKSUnavailable when jwks refresh fails, got %v", err)
	}
}

func TestClientForbidsRedirects(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://evil.example/steal", http.StatusFound)
	}))
	defer srv.Close()

	client := NewClient(srv.URL, "sb_publishable_test", srv.Client())
	if _, err := client.ExchangePKCE(context.Background(), "code", "verifier"); err == nil {
		t.Fatal("expected redirect to be rejected")
	}
}

func TestJWKSVerifierPreservesDeadlineExceededUnwrap(t *testing.T) {
	_, jwk1 := makeES256KeyAndJWK(t, "kid-1")
	priv2, _ := makeES256KeyAndJWK(t, "kid-2")

	var slow atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if slow.Load() {
			select {
			case <-r.Context().Done():
				return
			case <-time.After(2 * time.Second):
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]any{jwk1}})
	}))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	verifier, err := NewJWKSVerifier(ctx, srv.URL, srv.Client())
	if err != nil {
		t.Fatalf("new verifier: %v", err)
	}
	slow.Store(true)
	unknownKIDJWT := signTestJWT(t, priv2, "kid-2", srv.URL+"/auth/v1", "user-456", time.Now().Add(10*time.Minute))
	verifyCtx, verifyCancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer verifyCancel()

	_, err = verifier.Verify(verifyCtx, unknownKIDJWT)
	if !errors.Is(err, ErrJWKSUnavailable) {
		t.Fatalf("expected ErrJWKSUnavailable, got %v", err)
	}
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected DeadlineExceeded to remain in error unwrap chain, got %v", err)
	}
}

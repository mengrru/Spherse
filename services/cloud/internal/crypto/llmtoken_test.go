package crypto

import (
	"bytes"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestParseKeyRingDoesNotLeakRawSecretOnError(t *testing.T) {
	secret := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{9}, 32))
	_, err := ParseKeyRing(secret)
	if err == nil {
		t.Fatal("expected parse error for missing key id")
	}
	if strings.Contains(err.Error(), secret) {
		t.Fatalf("error leaked raw secret: %v", err)
	}

	overlongID := strings.Repeat("S", 70)
	_, err = ParseKeyRing(overlongID + ":" + secret)
	if err == nil {
		t.Fatal("expected parse error for overlong key id")
	}
	if strings.Contains(err.Error(), overlongID) || strings.Contains(err.Error(), secret) {
		t.Fatalf("error leaked raw input: %v", err)
	}
}

func TestLLMTokenIssueVerifyAndRotation(t *testing.T) {
	k1 := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32))
	k2 := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{2}, 32))
	kr1, err := ParseKeyRing("v1:" + k1)
	if err != nil {
		t.Fatalf("parse kr1: %v", err)
	}
	krRotated, err := ParseKeyRing("v2:" + k2 + ",v1:" + k1)
	if err != nil {
		t.Fatalf("parse krRotated: %v", err)
	}

	now := time.Date(2026, 12, 13, 10, 0, 0, 0, time.UTC)
	mgr1 := NewLLMTokenManager(kr1, 5*time.Minute).WithNow(func() time.Time { return now })
	sidHash := SHA256Bytes("raw-session-id")

	token, exp, err := mgr1.Issue("user-1", sidHash)
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	if !exp.Equal(now.Add(5 * time.Minute)) {
		t.Fatalf("unexpected exp: %v", exp)
	}

	mgrRotated := NewLLMTokenManager(krRotated, 5*time.Minute).WithNow(func() time.Time { return now.Add(time.Minute) })
	claims, err := mgrRotated.Verify(token)
	if err != nil {
		t.Fatalf("verify rotated token failed: %v", err)
	}
	if claims.UserID != "user-1" || !bytes.Equal(claims.SessionIDHash, sidHash) || claims.Scope != LLMTokenScope {
		t.Fatalf("unexpected claims: %+v", claims)
	}

	mgrExpired := NewLLMTokenManager(kr1, 5*time.Minute).WithNow(func() time.Time { return now.Add(6 * time.Minute) })
	if _, err := mgrExpired.Verify(token); !errors.Is(err, ErrExpiredLLMToken) {
		t.Fatalf("expected ErrExpiredLLMToken, got %v", err)
	}

	signingKey, _ := kr1.LLMTokenSigningKey("v1")
	badScope := jwt.NewWithClaims(jwt.SigningMethodHS256, llmJWTClaims{
		SID:   strings.Repeat("a", 64),
		Scope: "account:admin",
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    LLMTokenIssuer,
			Subject:   "user-1",
			Audience:  jwt.ClaimStrings{LLMTokenAudience},
			ExpiresAt: jwt.NewNumericDate(now.Add(5 * time.Minute)),
		},
	})
	badScope.Header["kid"] = "v1"
	signedBadScope, _ := badScope.SignedString(signingKey)
	if _, err := mgr1.Verify(signedBadScope); !errors.Is(err, ErrInvalidLLMToken) {
		t.Fatalf("expected ErrInvalidLLMToken for bad scope, got %v", err)
	}

	missingSID := jwt.NewWithClaims(jwt.SigningMethodHS256, llmJWTClaims{
		SID:   "",
		Scope: LLMTokenScope,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    LLMTokenIssuer,
			Subject:   "user-1",
			Audience:  jwt.ClaimStrings{LLMTokenAudience},
			ExpiresAt: jwt.NewNumericDate(now.Add(5 * time.Minute)),
		},
	})
	missingSID.Header["kid"] = "v1"
	signedMissingSID, _ := missingSID.SignedString(signingKey)
	if _, err := mgr1.Verify(signedMissingSID); !errors.Is(err, ErrInvalidLLMToken) {
		t.Fatalf("expected ErrInvalidLLMToken for missing sid, got %v", err)
	}
}

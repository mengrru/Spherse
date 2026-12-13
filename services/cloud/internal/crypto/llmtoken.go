package crypto

import (
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	DefaultLLMTokenTTL = 5 * time.Minute
	LLMTokenIssuer     = "spherse-cloud"
	LLMTokenAudience   = "spherse-llm-proxy"
	LLMTokenScope      = "llm:invoke"
	llmTokenLeeway     = 15 * time.Second
	sessionIDHashBytes = 32
)

var (
	ErrInvalidLLMToken = errors.New("invalid llm token")
	ErrExpiredLLMToken = errors.New("expired llm token")
)

type LLMTokenClaims struct {
	UserID        string
	SessionIDHash []byte
	Scope         string
	ExpiresAt     time.Time
}

type llmJWTClaims struct {
	SID   string `json:"sid"`
	Scope string `json:"scope"`
	jwt.RegisteredClaims
}

type LLMTokenManager struct {
	keys *KeyRing
	ttl  time.Duration
	now  func() time.Time
}

func NewLLMTokenManager(keys *KeyRing, ttl time.Duration) *LLMTokenManager {
	if ttl <= 0 {
		ttl = DefaultLLMTokenTTL
	}
	return &LLMTokenManager{
		keys: keys,
		ttl:  ttl,
		now:  time.Now,
	}
}

func (m *LLMTokenManager) WithNow(now func() time.Time) *LLMTokenManager {
	if now != nil {
		m.now = now
	}
	return m
}

func (m *LLMTokenManager) Issue(userID string, sidHash []byte) (string, time.Time, error) {
	if m == nil || m.keys == nil {
		return "", time.Time{}, errors.New("llm token manager not initialized")
	}
	uid := strings.TrimSpace(userID)
	if uid == "" {
		return "", time.Time{}, errors.New("user id is required")
	}
	if len(sidHash) != sessionIDHashBytes {
		return "", time.Time{}, fmt.Errorf("session id hash must be %d bytes", sessionIDHashBytes)
	}
	keyID := m.keys.ActiveKeyID()
	signingKey, ok := m.keys.LLMTokenSigningKey(keyID)
	if !ok {
		return "", time.Time{}, errors.New("active signing key not available")
	}
	defer clear(signingKey)

	now := m.now().UTC()
	exp := now.Add(m.ttl)
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, llmJWTClaims{
		SID:   hex.EncodeToString(sidHash),
		Scope: LLMTokenScope,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    LLMTokenIssuer,
			Subject:   uid,
			Audience:  jwt.ClaimStrings{LLMTokenAudience},
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(exp),
		},
	})
	tok.Header["kid"] = keyID
	signed, err := tok.SignedString(signingKey)
	if err != nil {
		return "", time.Time{}, fmt.Errorf("sign llm token: %w", err)
	}
	return signed, exp, nil
}

func (m *LLMTokenManager) Verify(tokenString string) (*LLMTokenClaims, error) {
	if m == nil || m.keys == nil {
		return nil, ErrInvalidLLMToken
	}
	trimmed := strings.TrimSpace(tokenString)
	if trimmed == "" {
		return nil, ErrInvalidLLMToken
	}
	claims := &llmJWTClaims{}
	parser := jwt.NewParser(
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithIssuer(LLMTokenIssuer),
		jwt.WithAudience(LLMTokenAudience),
		jwt.WithLeeway(llmTokenLeeway),
		jwt.WithExpirationRequired(),
		jwt.WithTimeFunc(m.now),
	)
	tok, err := parser.ParseWithClaims(trimmed, claims, func(token *jwt.Token) (any, error) {
		kid, _ := token.Header["kid"].(string)
		if kid == "" {
			return nil, ErrInvalidLLMToken
		}
		signingKey, ok := m.keys.LLMTokenSigningKey(kid)
		if !ok {
			return nil, ErrInvalidLLMToken
		}
		return signingKey, nil
	})
	if err != nil {
		if errors.Is(err, jwt.ErrTokenExpired) {
			return nil, ErrExpiredLLMToken
		}
		return nil, ErrInvalidLLMToken
	}
	if !tok.Valid {
		return nil, ErrInvalidLLMToken
	}
	uid := strings.TrimSpace(claims.Subject)
	if uid == "" || claims.Scope != LLMTokenScope || claims.ExpiresAt == nil {
		return nil, ErrInvalidLLMToken
	}
	if len(claims.SID) != sessionIDHashBytes*2 {
		return nil, ErrInvalidLLMToken
	}
	sidBytes, err := hex.DecodeString(claims.SID)
	if err != nil || len(sidBytes) != sessionIDHashBytes {
		return nil, ErrInvalidLLMToken
	}
	return &LLMTokenClaims{
		UserID:        uid,
		SessionIDHash: sidBytes,
		Scope:         claims.Scope,
		ExpiresAt:     claims.ExpiresAt.Time,
	}, nil
}

package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"strings"
)

const (
	keySize      = 32
	nonceSize    = 12
	maxKeyIDLen  = 64
	minCipherLen = 2 + nonceSize
)

type keyEntry struct {
	id   string
	aead cipher.AEAD
}

type KeyRing struct {
	active keyEntry
	byID   map[string]keyEntry
}

func ParseKeyRing(raw string) (*KeyRing, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("encryption keys are required")
	}
	parts := strings.Split(trimmed, ",")
	byID := make(map[string]keyEntry, len(parts))
	var active keyEntry
	for idx, part := range parts {
		item := strings.TrimSpace(part)
		if item == "" {
			return nil, errors.New("empty key entry in encryption keys")
		}
		id, encoded, ok := strings.Cut(item, ":")
		if !ok {
			return nil, fmt.Errorf("invalid key entry %q: expected <id>:<base64>", item)
		}
		id = strings.TrimSpace(id)
		encoded = strings.TrimSpace(encoded)
		if id == "" || len(id) > maxKeyIDLen || strings.Contains(id, "|") {
			return nil, fmt.Errorf("invalid key id %q", id)
		}
		if _, exists := byID[id]; exists {
			return nil, fmt.Errorf("duplicate key id %q", id)
		}
		rawKey, err := decodeKeyBytes(encoded)
		if err != nil {
			return nil, fmt.Errorf("decode key %q: %w", id, err)
		}
		if len(rawKey) != keySize {
			return nil, fmt.Errorf("key %q must be %d bytes, got %d", id, keySize, len(rawKey))
		}
		block, err := aes.NewCipher(rawKey)
		if err != nil {
			return nil, fmt.Errorf("init cipher for key %q: %w", id, err)
		}
		aead, err := cipher.NewGCM(block)
		if err != nil {
			return nil, fmt.Errorf("init gcm for key %q: %w", id, err)
		}
		entry := keyEntry{id: id, aead: aead}
		byID[id] = entry
		if idx == 0 {
			active = entry
		}
	}
	return &KeyRing{active: active, byID: byID}, nil
}

func decodeKeyBytes(encoded string) ([]byte, error) {
	if b, err := base64.StdEncoding.DecodeString(encoded); err == nil {
		return b, nil
	}
	if b, err := base64.RawStdEncoding.DecodeString(encoded); err == nil {
		return b, nil
	}
	return base64.RawURLEncoding.DecodeString(encoded)
}

func buildAAD(keyID, purpose, binding string) []byte {
	if binding == "" {
		return []byte(keyID + "|" + purpose)
	}
	return []byte(keyID + "|" + purpose + "|" + binding)
}

func (r *KeyRing) Encrypt(purpose, binding string, plaintext []byte) ([]byte, error) {
	if r == nil {
		return nil, errors.New("key ring is nil")
	}
	if purpose == "" {
		return nil, errors.New("purpose is required")
	}
	nonce := make([]byte, nonceSize)
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, fmt.Errorf("generate nonce: %w", err)
	}
	aad := buildAAD(r.active.id, purpose, binding)
	sealed := r.active.aead.Seal(nil, nonce, plaintext, aad)
	out := make([]byte, 0, 1+len(r.active.id)+len(nonce)+len(sealed))
	out = append(out, byte(len(r.active.id)))
	out = append(out, r.active.id...)
	out = append(out, nonce...)
	out = append(out, sealed...)
	return out, nil
}

func (r *KeyRing) Decrypt(purpose, binding string, ciphertext []byte) ([]byte, error) {
	if r == nil {
		return nil, errors.New("key ring is nil")
	}
	if purpose == "" {
		return nil, errors.New("purpose is required")
	}
	if len(ciphertext) < minCipherLen {
		return nil, errors.New("ciphertext too short")
	}
	idLen := int(ciphertext[0])
	if idLen == 0 || idLen > maxKeyIDLen || len(ciphertext) < 1+idLen+nonceSize {
		return nil, errors.New("invalid ciphertext header")
	}
	keyID := string(ciphertext[1 : 1+idLen])
	entry, ok := r.byID[keyID]
	if !ok {
		return nil, fmt.Errorf("unknown key id %q", keyID)
	}
	nonceStart := 1 + idLen
	nonceEnd := nonceStart + nonceSize
	nonce := ciphertext[nonceStart:nonceEnd]
	body := ciphertext[nonceEnd:]
	aad := buildAAD(keyID, purpose, binding)
	plain, err := entry.aead.Open(nil, nonce, body, aad)
	if err != nil {
		return nil, errors.New("decrypt failed")
	}
	return plain, nil
}

func RandomBase64URL(numBytes int) (string, error) {
	if numBytes <= 0 {
		return "", errors.New("numBytes must be positive")
	}
	buf := make([]byte, numBytes)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return "", fmt.Errorf("read random bytes: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func SHA256Bytes(value string) []byte {
	sum := sha256.Sum256([]byte(value))
	return sum[:]
}

func PKCEChallengeS256(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

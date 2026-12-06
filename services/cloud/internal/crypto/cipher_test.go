package crypto

import (
	"bytes"
	"encoding/base64"
	"testing"
)

func makeTestKey(seed byte) string {
	key := bytes.Repeat([]byte{seed}, 32)
	return base64.StdEncoding.EncodeToString(key)
}

func TestKeyRingEncryptDecryptAndRotation(t *testing.T) {
	k1 := makeTestKey(1)
	k2 := makeTestKey(2)

	ringV1, err := ParseKeyRing("v1:" + k1)
	if err != nil {
		t.Fatalf("parse ring v1: %v", err)
	}
	ct, err := ringV1.Encrypt("access", "sid-abc", []byte("secret-jwt"))
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}

	ringV2, err := ParseKeyRing("v2:" + k2 + ",v1:" + k1)
	if err != nil {
		t.Fatalf("parse ring v2: %v", err)
	}
	plain, err := ringV2.Decrypt("access", "sid-abc", ct)
	if err != nil {
		t.Fatalf("decrypt rotated: %v", err)
	}
	if string(plain) != "secret-jwt" {
		t.Fatalf("expected secret-jwt, got %q", string(plain))
	}

	ct2, err := ringV2.Encrypt("access", "sid-abc", []byte("fresh-jwt"))
	if err != nil {
		t.Fatalf("encrypt v2: %v", err)
	}
	if _, err := ringV1.Decrypt("access", "sid-abc", ct2); err == nil {
		t.Fatal("expected ringV1 to fail decrypting v2 ciphertext")
	}
}

func TestKeyRingRejectsTamperingAndCrossAAD(t *testing.T) {
	ring, err := ParseKeyRing("v1:" + makeTestKey(9))
	if err != nil {
		t.Fatalf("parse ring: %v", err)
	}
	ct, err := ring.Encrypt("access", "sid-1", []byte("payload"))
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}
	if _, err := ring.Decrypt("refresh", "sid-1", ct); err == nil {
		t.Fatal("expected different purpose to fail")
	}
	if _, err := ring.Decrypt("access", "sid-2", ct); err == nil {
		t.Fatal("expected different binding to fail")
	}
	tampered := append([]byte(nil), ct...)
	tampered[len(tampered)-1] ^= 0xff
	if _, err := ring.Decrypt("access", "sid-1", tampered); err == nil {
		t.Fatal("expected tampered ciphertext to fail")
	}
}

func TestParseKeyRingValidation(t *testing.T) {
	valid := makeTestKey(3)
	cases := []string{
		"",
		"missing-colon",
		":abc",
		"bad|id:" + valid,
		"v1:not-base64!!!",
		"v1:" + base64.StdEncoding.EncodeToString([]byte("short")),
		"v1:" + valid + ",v1:" + valid,
	}
	for _, tc := range cases {
		if _, err := ParseKeyRing(tc); err == nil {
			t.Errorf("expected error for %q", tc)
		}
	}
}

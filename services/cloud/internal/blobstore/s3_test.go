package blobstore

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestS3StorePresignPutAndGet(t *testing.T) {
	fixedNow := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	store, err := NewS3Store(S3Config{
		Endpoint:        "https://acct123.r2.cloudflarestorage.com",
		Region:          "auto",
		Bucket:          "spherse-sync-dev",
		AccessKeyID:     "AKIA_TEST",
		SecretAccessKey: "SECRET_TEST",
		ForcePathStyle:  true,
		Now:             func() time.Time { return fixedNow },
	})
	if err != nil {
		t.Fatalf("new s3 store: %v", err)
	}

	payload := []byte("hello spherse sync")
	sum := sha256.Sum256(payload)
	shaHex := hex.EncodeToString(sum[:])
	shaB64 := base64.StdEncoding.EncodeToString(sum[:])

	putRes, err := store.PresignPut(context.Background(), "spaces/s1/blobs/ab/"+shaHex+"/obj1", int64(len(payload)), shaHex, 10*time.Minute)
	if err != nil {
		t.Fatalf("presign put: %v", err)
	}
	if putRes.Method != http.MethodPut {
		t.Fatalf("expected PUT, got %q", putRes.Method)
	}
	if !putRes.ExpiresAt.Equal(fixedNow.Add(10 * time.Minute)) {
		t.Fatalf("unexpected expiresAt: %v", putRes.ExpiresAt)
	}
	if putRes.Headers["x-amz-checksum-sha256"] != shaB64 {
		t.Fatalf("expected checksum header %q, got %q", shaB64, putRes.Headers["x-amz-checksum-sha256"])
	}
	if putRes.Headers["Content-Type"] != "application/octet-stream" {
		t.Fatalf("unexpected content-type header: %q", putRes.Headers["Content-Type"])
	}
	if _, hasCL := putRes.Headers["Content-Length"]; hasCL {
		t.Fatalf("Content-Length should not be returned in client headers map")
	}

	parsedPut, err := url.Parse(putRes.URL)
	if err != nil {
		t.Fatalf("parse put url: %v", err)
	}
	if parsedPut.Host != "acct123.r2.cloudflarestorage.com" {
		t.Fatalf("unexpected host: %q", parsedPut.Host)
	}
	if parsedPut.Path != "/spherse-sync-dev/spaces/s1/blobs/ab/"+shaHex+"/obj1" {
		t.Fatalf("unexpected path: %q", parsedPut.Path)
	}
	q := parsedPut.Query()
	if q.Get("X-Amz-Algorithm") != "AWS4-HMAC-SHA256" {
		t.Fatalf("unexpected algorithm: %q", q.Get("X-Amz-Algorithm"))
	}
	if q.Get("X-Amz-SignedHeaders") != "content-length;content-type;host;x-amz-checksum-sha256" {
		t.Fatalf("unexpected signed headers: %q", q.Get("X-Amz-SignedHeaders"))
	}
	if q.Get("X-Amz-Expires") != "600" {
		t.Fatalf("unexpected expires: %q", q.Get("X-Amz-Expires"))
	}
	if len(q.Get("X-Amz-Signature")) != 64 {
		t.Fatalf("expected 64-hex signature, got %q", q.Get("X-Amz-Signature"))
	}

	getURL, getExp, err := store.PresignGet(context.Background(), "spaces/s1/blobs/ab/"+shaHex+"/obj1", 5*time.Minute)
	if err != nil {
		t.Fatalf("presign get: %v", err)
	}
	if !getExp.Equal(fixedNow.Add(5 * time.Minute)) {
		t.Fatalf("unexpected get expires: %v", getExp)
	}
	parsedGet, err := url.Parse(getURL)
	if err != nil {
		t.Fatalf("parse get url: %v", err)
	}
	gq := parsedGet.Query()
	if gq.Get("response-content-type") != "application/octet-stream" {
		t.Fatalf("missing safe response-content-type: %q", gq.Get("response-content-type"))
	}
	if gq.Get("response-content-disposition") != "attachment" {
		t.Fatalf("missing attachment disposition: %q", gq.Get("response-content-disposition"))
	}
	if gq.Get("X-Amz-SignedHeaders") != "host" {
		t.Fatalf("unexpected get signed headers: %q", gq.Get("X-Amz-SignedHeaders"))
	}
}

func TestS3StoreHeadAndDelete(t *testing.T) {
	var seenMethods []string
	var seenAuth []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenMethods = append(seenMethods, r.Method)
		seenAuth = append(seenAuth, r.Header.Get("Authorization"))
		switch {
		case r.Method == http.MethodHead && strings.HasSuffix(r.URL.Path, "/exists"):
			w.Header().Set("Content-Length", "42")
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodHead && strings.HasSuffix(r.URL.Path, "/missing"):
			w.WriteHeader(http.StatusNotFound)
		case r.Method == http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer srv.Close()

	store, err := NewS3Store(S3Config{
		Endpoint:        srv.URL,
		Region:          "auto",
		Bucket:          "test-bucket",
		AccessKeyID:     "AKIA_TEST",
		SecretAccessKey: "SECRET_TEST",
		ForcePathStyle:  true,
		HTTPClient:      srv.Client(),
	})
	if err != nil {
		t.Fatalf("new s3 store: %v", err)
	}

	size, ok, err := store.Head(context.Background(), "k/exists")
	if err != nil || !ok || size != 42 {
		t.Fatalf("head exists failed: size=%d ok=%v err=%v", size, ok, err)
	}
	size, ok, err = store.Head(context.Background(), "k/missing")
	if err != nil || ok || size != 0 {
		t.Fatalf("head missing failed: size=%d ok=%v err=%v", size, ok, err)
	}
	if err := store.Delete(context.Background(), "k/exists"); err != nil {
		t.Fatalf("delete failed: %v", err)
	}
	if len(seenMethods) != 3 {
		t.Fatalf("expected 3 requests, got %d", len(seenMethods))
	}
	for i, auth := range seenAuth {
		if !strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential=AKIA_TEST/") {
			t.Fatalf("request %d missing SigV4 auth header: %q", i, auth)
		}
	}
}

func TestS3StoreSigV4DeterminismVirtualHostAndErrors(t *testing.T) {
	fixedNow := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	store, err := NewS3Store(S3Config{
		Endpoint:        "https://oss-cn-hangzhou.aliyuncs.com",
		Region:          "oss-cn-hangzhou",
		Bucket:          "spherse-sync",
		AccessKeyID:     "AKIA_VHOST",
		SecretAccessKey: "SECRET_VHOST",
		ForcePathStyle:  false,
		Now:             func() time.Time { return fixedNow },
	})
	if err != nil {
		t.Fatalf("new vhost store: %v", err)
	}

	getURL, _, err := store.PresignGet(context.Background(), "spaces/s1/blobs/aa/bb", 60*time.Second)
	if err != nil {
		t.Fatalf("presign get vhost: %v", err)
	}
	u, err := url.Parse(getURL)
	if err != nil {
		t.Fatalf("parse url: %v", err)
	}
	if u.Host != "spherse-sync.oss-cn-hangzhou.aliyuncs.com" || u.Path != "/spaces/s1/blobs/aa/bb" {
		t.Fatalf("unexpected vhost target: host=%q path=%q", u.Host, u.Path)
	}
	canonicalReq := strings.Join([]string{
		"GET",
		"/spaces/s1/blobs/aa/bb",
		strings.TrimSuffix(u.RawQuery, "&X-Amz-Signature="+u.Query().Get("X-Amz-Signature")),
		"host:spherse-sync.oss-cn-hangzhou.aliyuncs.com\n",
		"host",
		"UNSIGNED-PAYLOAD",
	}, "\n")
	sts := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		"20270102T120000Z",
		"20270102/oss-cn-hangzhou/s3/aws4_request",
		sha256HexString(canonicalReq),
	}, "\n")
	expectedSig := hex.EncodeToString(hmacSHA256(deriveSigningKey("SECRET_VHOST", "20270102", "oss-cn-hangzhou", "s3"), sts))
	if gotSig := u.Query().Get("X-Amz-Signature"); gotSig != expectedSig {
		t.Fatalf("SigV4 signature mismatch: got %q want %q", gotSig, expectedSig)
	}

	errSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodHead && strings.HasSuffix(r.URL.Path, "/err500"):
			w.WriteHeader(http.StatusInternalServerError)
		case r.Method == http.MethodDelete && strings.HasSuffix(r.URL.Path, "/missing"):
			w.WriteHeader(http.StatusNotFound)
		case r.Method == http.MethodDelete && strings.HasSuffix(r.URL.Path, "/err500"):
			w.WriteHeader(http.StatusInternalServerError)
		default:
			w.WriteHeader(http.StatusOK)
		}
	}))
	defer errSrv.Close()

	errStore, err := NewS3Store(S3Config{
		Endpoint:        errSrv.URL,
		Region:          "auto",
		Bucket:          "b",
		AccessKeyID:     "k",
		SecretAccessKey: "s",
		ForcePathStyle:  true,
		HTTPClient:      errSrv.Client(),
	})
	if err != nil {
		t.Fatalf("new err store: %v", err)
	}
	if _, _, err := errStore.Head(context.Background(), "err500"); err == nil {
		t.Fatal("expected Head 500 to fail")
	}
	if err := errStore.Delete(context.Background(), "missing"); err != nil {
		t.Fatalf("expected Delete 404 to be idempotent, got %v", err)
	}
	if err := errStore.Delete(context.Background(), "err500"); err == nil {
		t.Fatal("expected Delete 500 to fail")
	}
}

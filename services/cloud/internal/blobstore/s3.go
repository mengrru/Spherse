package blobstore

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	s3Service          = "s3"
	sigV4Algorithm     = "AWS4-HMAC-SHA256"
	unsignedPayload    = "UNSIGNED-PAYLOAD"
	emptyPayloadSHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
	octetStreamType    = "application/octet-stream"
)

type PutPresignResult struct {
	URL       string
	Method    string
	Headers   map[string]string
	ExpiresAt time.Time
}

type BlobStore interface {
	PresignPut(ctx context.Context, key string, sizeBytes int64, sha256Hex string, ttl time.Duration) (PutPresignResult, error)
	PresignGet(ctx context.Context, key string, ttl time.Duration) (string, time.Time, error)
	Head(ctx context.Context, key string) (sizeBytes int64, exists bool, err error)
	Delete(ctx context.Context, key string) error
}

type S3Config struct {
	Endpoint        string
	Region          string
	Bucket          string
	AccessKeyID     string
	SecretAccessKey string
	ForcePathStyle  bool
	HTTPClient      *http.Client
	Now             func() time.Time
}

type S3Store struct {
	endpoint        *url.URL
	region          string
	bucket          string
	accessKeyID     string
	secretAccessKey string
	forcePathStyle  bool
	httpClient      *http.Client
	now             func() time.Time
}

func NewS3Store(cfg S3Config) (*S3Store, error) {
	if strings.TrimSpace(cfg.Endpoint) == "" {
		return nil, errors.New("blob store endpoint is required")
	}
	u, err := url.Parse(strings.TrimSpace(cfg.Endpoint))
	if err != nil || !u.IsAbs() || u.Host == "" {
		return nil, fmt.Errorf("invalid blob store endpoint %q", cfg.Endpoint)
	}
	if strings.TrimSpace(cfg.Bucket) == "" {
		return nil, errors.New("blob store bucket is required")
	}
	if strings.TrimSpace(cfg.AccessKeyID) == "" || strings.TrimSpace(cfg.SecretAccessKey) == "" {
		return nil, errors.New("blob store credentials are required")
	}
	region := strings.TrimSpace(cfg.Region)
	if region == "" {
		region = "auto"
	}
	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	u.Path = strings.TrimRight(u.Path, "/")
	return &S3Store{
		endpoint:        u,
		region:          region,
		bucket:          strings.TrimSpace(cfg.Bucket),
		accessKeyID:     strings.TrimSpace(cfg.AccessKeyID),
		secretAccessKey: strings.TrimSpace(cfg.SecretAccessKey),
		forcePathStyle:  cfg.ForcePathStyle,
		httpClient:      client,
		now:             nowFn,
	}, nil
}

func (s *S3Store) PresignPut(_ context.Context, key string, sizeBytes int64, sha256Hex string, ttl time.Duration) (PutPresignResult, error) {
	if strings.TrimSpace(key) == "" {
		return PutPresignResult{}, errors.New("blob key is required")
	}
	if sizeBytes <= 0 {
		return PutPresignResult{}, errors.New("sizeBytes must be positive")
	}
	shaBytes, err := hex.DecodeString(strings.ToLower(strings.TrimSpace(sha256Hex)))
	if err != nil || len(shaBytes) != sha256.Size {
		return PutPresignResult{}, errors.New("invalid sha256 hex")
	}
	if ttl <= 0 {
		ttl = 10 * time.Minute
	}
	expiresSec := int64(ttl.Seconds())
	if expiresSec < 1 {
		expiresSec = 1
	}
	if expiresSec > 604800 {
		expiresSec = 604800
	}

	checksumB64 := base64.StdEncoding.EncodeToString(shaBytes)
	now := s.now().UTC()
	host, canonicalURI, baseURL := s.objectTarget(key)

	signedHeadersMap := map[string]string{
		"content-length":        strconv.FormatInt(sizeBytes, 10),
		"content-type":          octetStreamType,
		"host":                  host,
		"x-amz-checksum-sha256": checksumB64,
	}

	signedURL := s.presignQuery(http.MethodPut, baseURL, canonicalURI, nil, signedHeadersMap, now, expiresSec)
	return PutPresignResult{
		URL:    signedURL,
		Method: http.MethodPut,
		Headers: map[string]string{
			"Content-Type":          octetStreamType,
			"x-amz-checksum-sha256": checksumB64,
		},
		ExpiresAt: now.Add(time.Duration(expiresSec) * time.Second),
	}, nil
}

func (s *S3Store) PresignGet(_ context.Context, key string, ttl time.Duration) (string, time.Time, error) {
	if strings.TrimSpace(key) == "" {
		return "", time.Time{}, errors.New("blob key is required")
	}
	if ttl <= 0 {
		ttl = 10 * time.Minute
	}
	expiresSec := int64(ttl.Seconds())
	if expiresSec < 1 {
		expiresSec = 1
	}
	if expiresSec > 604800 {
		expiresSec = 604800
	}

	now := s.now().UTC()
	host, canonicalURI, baseURL := s.objectTarget(key)

	extraQuery := map[string]string{
		"response-content-disposition": "attachment",
		"response-content-type":        octetStreamType,
	}
	signedHeadersMap := map[string]string{
		"host": host,
	}

	signedURL := s.presignQuery(http.MethodGet, baseURL, canonicalURI, extraQuery, signedHeadersMap, now, expiresSec)
	return signedURL, now.Add(time.Duration(expiresSec) * time.Second), nil
}

func (s *S3Store) Head(ctx context.Context, key string) (int64, bool, error) {
	if strings.TrimSpace(key) == "" {
		return 0, false, errors.New("blob key is required")
	}
	req, err := s.newSignedRequest(ctx, http.MethodHead, key)
	if err != nil {
		return 0, false, err
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return 0, false, err
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()

	if resp.StatusCode == http.StatusNotFound {
		return 0, false, nil
	}
	if resp.StatusCode != http.StatusOK {
		return 0, false, fmt.Errorf("s3 head %q: unexpected status %d", key, resp.StatusCode)
	}
	rawLen := strings.TrimSpace(resp.Header.Get("Content-Length"))
	if rawLen == "" {
		if resp.ContentLength >= 0 {
			return resp.ContentLength, true, nil
		}
		return 0, false, fmt.Errorf("s3 head %q: missing Content-Length", key)
	}
	size, err := strconv.ParseInt(rawLen, 10, 64)
	if err != nil || size < 0 {
		return 0, false, fmt.Errorf("s3 head %q: invalid Content-Length %q", key, rawLen)
	}
	return size, true, nil
}

func (s *S3Store) Delete(ctx context.Context, key string) error {
	if strings.TrimSpace(key) == "" {
		return errors.New("blob key is required")
	}
	req, err := s.newSignedRequest(ctx, http.MethodDelete, key)
	if err != nil {
		return err
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()

	if resp.StatusCode == http.StatusNoContent || resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusNotFound {
		return nil
	}
	return fmt.Errorf("s3 delete %q: unexpected status %d", key, resp.StatusCode)
}

func (s *S3Store) objectTarget(key string) (host, canonicalURI, baseURL string) {
	trimmedKey := strings.TrimLeft(key, "/")
	if s.forcePathStyle {
		host = s.endpoint.Host
		prefix := strings.TrimRight(s.endpoint.Path, "/")
		rawPath := prefix + "/" + s.bucket + "/" + trimmedKey
		canonicalURI = encodeS3Path(rawPath)
		baseURL = s.endpoint.Scheme + "://" + host + canonicalURI
		return host, canonicalURI, baseURL
	}
	host = s.bucket + "." + s.endpoint.Host
	prefix := strings.TrimRight(s.endpoint.Path, "/")
	rawPath := prefix + "/" + trimmedKey
	canonicalURI = encodeS3Path(rawPath)
	baseURL = s.endpoint.Scheme + "://" + host + canonicalURI
	return host, canonicalURI, baseURL
}

func (s *S3Store) presignQuery(
	method, baseURL, canonicalURI string,
	extraQuery map[string]string,
	signedHeadersMap map[string]string,
	now time.Time,
	expiresSec int64,
) string {
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	scope := fmt.Sprintf("%s/%s/%s/aws4_request", dateStamp, s.region, s3Service)

	canonicalHeaders, signedHeaders := buildCanonicalHeaders(signedHeadersMap)

	query := make(map[string]string, len(extraQuery)+5)
	for k, v := range extraQuery {
		query[k] = v
	}
	query["X-Amz-Algorithm"] = sigV4Algorithm
	query["X-Amz-Credential"] = s.accessKeyID + "/" + scope
	query["X-Amz-Date"] = amzDate
	query["X-Amz-Expires"] = strconv.FormatInt(expiresSec, 10)
	query["X-Amz-SignedHeaders"] = signedHeaders

	canonicalQuery := buildCanonicalQuery(query)
	canonicalRequest := strings.Join([]string{
		method,
		canonicalURI,
		canonicalQuery,
		canonicalHeaders,
		signedHeaders,
		unsignedPayload,
	}, "\n")

	stringToSign := strings.Join([]string{
		sigV4Algorithm,
		amzDate,
		scope,
		sha256HexString(canonicalRequest),
	}, "\n")

	signingKey := deriveSigningKey(s.secretAccessKey, dateStamp, s.region, s3Service)
	signature := hex.EncodeToString(hmacSHA256(signingKey, stringToSign))

	return baseURL + "?" + canonicalQuery + "&X-Amz-Signature=" + signature
}

func (s *S3Store) newSignedRequest(ctx context.Context, method, key string) (*http.Request, error) {
	now := s.now().UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")
	scope := fmt.Sprintf("%s/%s/%s/aws4_request", dateStamp, s.region, s3Service)

	host, canonicalURI, baseURL := s.objectTarget(key)
	req, err := http.NewRequestWithContext(ctx, method, baseURL, nil)
	if err != nil {
		return nil, err
	}
	req.Host = host
	req.Header.Set("X-Amz-Date", amzDate)
	req.Header.Set("X-Amz-Content-Sha256", emptyPayloadSHA256)

	headersMap := map[string]string{
		"host":                 host,
		"x-amz-content-sha256": emptyPayloadSHA256,
		"x-amz-date":           amzDate,
	}
	canonicalHeaders, signedHeaders := buildCanonicalHeaders(headersMap)
	canonicalRequest := strings.Join([]string{
		method,
		canonicalURI,
		"",
		canonicalHeaders,
		signedHeaders,
		emptyPayloadSHA256,
	}, "\n")

	stringToSign := strings.Join([]string{
		sigV4Algorithm,
		amzDate,
		scope,
		sha256HexString(canonicalRequest),
	}, "\n")

	signingKey := deriveSigningKey(s.secretAccessKey, dateStamp, s.region, s3Service)
	signature := hex.EncodeToString(hmacSHA256(signingKey, stringToSign))

	authHeader := fmt.Sprintf(
		"%s Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		sigV4Algorithm,
		s.accessKeyID,
		scope,
		signedHeaders,
		signature,
	)
	req.Header.Set("Authorization", authHeader)
	return req, nil
}

func buildCanonicalHeaders(headers map[string]string) (canonicalHeaders, signedHeaders string) {
	normalized := make(map[string]string, len(headers))
	keys := make([]string, 0, len(headers))
	for k, v := range headers {
		lk := strings.ToLower(k)
		if _, exists := normalized[lk]; !exists {
			keys = append(keys, lk)
		}
		normalized[lk] = strings.TrimSpace(v)
	}
	sort.Strings(keys)

	var b strings.Builder
	for _, k := range keys {
		b.WriteString(k)
		b.WriteByte(':')
		b.WriteString(normalized[k])
		b.WriteByte('\n')
	}
	return b.String(), strings.Join(keys, ";")
}

func buildCanonicalQuery(params map[string]string) string {
	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, awsURIEncode(k)+"="+awsURIEncode(params[k]))
	}
	return strings.Join(parts, "&")
}

func encodeS3Path(p string) string {
	if p == "" {
		return "/"
	}
	segments := strings.Split(p, "/")
	encoded := make([]string, len(segments))
	for i, seg := range segments {
		encoded[i] = awsURIEncode(seg)
	}
	res := strings.Join(encoded, "/")
	if !strings.HasPrefix(res, "/") {
		res = "/" + res
	}
	return res
}

func awsURIEncode(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			_, _ = fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func sha256HexString(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func hmacSHA256(key []byte, data string) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(data))
	return mac.Sum(nil)
}

func deriveSigningKey(secret, dateStamp, region, service string) []byte {
	kDate := hmacSHA256([]byte("AWS4"+secret), dateStamp)
	kRegion := hmacSHA256(kDate, region)
	kService := hmacSHA256(kRegion, service)
	return hmacSHA256(kService, "aws4_request")
}

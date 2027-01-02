package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
)

const (
	MaxReturnToLength              = 2048
	DefaultDeepSeekBaseURL         = "https://api.deepseek.com"
	DefaultInitialCreditsMicro     = int64(100_000_000)
	DefaultMaxConcurrentLLMStreams = 3
	DefaultDBMaxConns              = int32(10)
	MaxDBMaxConns                  = int32(100)
	DefaultBlobS3Region            = "auto"
	DefaultSyncMaxFileBytes        = int64(20 << 20)
	DefaultSyncMaxSpaceBytes       = int64(500 << 20)
	DefaultSyncMaxUserBytes        = int64(1 << 30)
	DefaultSyncMaxSpacesPerUser    = 20
)

type ModelPricingOverride struct {
	Provider            string `json:"provider"`
	UpstreamModel       string `json:"upstreamModel"`
	InputMissMicroPer1M int64  `json:"inputMissMicroPer1M"`
	InputHitMicroPer1M  int64  `json:"inputHitMicroPer1M"`
	OutputMicroPer1M    int64  `json:"outputMicroPer1M"`
	MaxTokensCap        int    `json:"maxTokensCap"`
	Enabled             *bool  `json:"enabled,omitempty"`
}

type ReturnPrefix struct {
	Scheme    string
	Host      string
	PathSlash string
	PathExact string
	Canonical string
}

type Config struct {
	CloudEnv                string
	Port                    int
	LogLevel                slog.Level
	DBMaxConns              int32
	PublicBaseURL           string
	SupabaseURL             string
	SupabasePublishableKey  string
	DatabaseURL             string
	MigrationDatabaseURL    string
	KeyRing                 *crypto.KeyRing
	AllowedOrigins          map[string]struct{}
	AllowedReturnPrefixes   []ReturnPrefix
	TrustedProxyPrefixes    []netip.Prefix
	DefaultReturnTo         *url.URL
	InsecureLocalDev        bool
	AutoMigrate             bool
	DeepSeekAPIKey          string
	DeepSeekBaseURL         string
	InitialCreditsMicro     int64
	MaxConcurrentLLMStreams int
	ModelPricingOverrides   map[string]ModelPricingOverride
	BlobS3Endpoint          string
	BlobS3Region            string
	BlobS3Bucket            string
	BlobS3AccessKeyID       string
	BlobS3SecretAccessKey   string
	BlobS3ForcePathStyle    bool
	SyncMaxFileBytes        int64
	SyncMaxSpaceBytes       int64
	SyncMaxUserBytes        int64
	SyncMaxSpacesPerUser    int
}

func LoadFromEnv() (*Config, error) {
	return Load(os.Getenv)
}

func Load(getenv func(string) string) (*Config, error) {
	cloudEnv := strings.TrimSpace(getenv("CLOUD_ENV"))
	if cloudEnv != "dev" && cloudEnv != "prod" {
		return nil, fmt.Errorf("CLOUD_ENV must be 'dev' or 'prod', got %q", cloudEnv)
	}

	port := 8787
	if rawPort := strings.TrimSpace(getenv("PORT")); rawPort != "" {
		parsed, err := strconv.Atoi(rawPort)
		if err != nil || parsed <= 0 || parsed > 65535 {
			return nil, fmt.Errorf("invalid PORT %q", rawPort)
		}
		port = parsed
	}

	logLevel, err := parseLogLevel(getenv("LOG_LEVEL"))
	if err != nil {
		return nil, fmt.Errorf("invalid LOG_LEVEL: %w", err)
	}

	dbMaxConns := DefaultDBMaxConns
	if rawConns := strings.TrimSpace(getenv("CLOUD_DB_MAX_CONNS")); rawConns != "" {
		parsed, err := strconv.Atoi(rawConns)
		if err != nil || parsed <= 0 || int32(parsed) > MaxDBMaxConns {
			return nil, fmt.Errorf("invalid CLOUD_DB_MAX_CONNS %q", rawConns)
		}
		dbMaxConns = int32(parsed)
	}

	insecureLocalDev, err := parseBoolDefault(getenv("INSECURE_LOCAL_DEV"), false)
	if err != nil {
		return nil, fmt.Errorf("invalid INSECURE_LOCAL_DEV: %w", err)
	}
	if cloudEnv == "prod" && insecureLocalDev {
		return nil, errors.New("INSECURE_LOCAL_DEV=true is forbidden when CLOUD_ENV=prod")
	}

	autoMigrate, err := parseBoolDefault(getenv("CLOUD_AUTO_MIGRATE"), true)
	if err != nil {
		return nil, fmt.Errorf("invalid CLOUD_AUTO_MIGRATE: %w", err)
	}

	publicBaseURL, err := parseStrictBaseURL(getenv("PUBLIC_BASE_URL"), cloudEnv == "prod")
	if err != nil {
		return nil, fmt.Errorf("invalid PUBLIC_BASE_URL: %w", err)
	}

	supabaseURL, err := parseStrictBaseURL(getenv("SUPABASE_URL"), true)
	if err != nil {
		return nil, fmt.Errorf("invalid SUPABASE_URL: %w", err)
	}

	supabaseKey := strings.TrimSpace(getenv("SUPABASE_PUBLISHABLE_KEY"))
	if supabaseKey == "" {
		return nil, errors.New("SUPABASE_PUBLISHABLE_KEY is required")
	}

	dbURL := strings.TrimSpace(getenv("DATABASE_URL"))
	if dbURL == "" {
		return nil, errors.New("DATABASE_URL is required")
	}
	if cloudEnv == "prod" {
		if err := validateProdDatabaseSSLMode(dbURL); err != nil {
			return nil, fmt.Errorf("invalid DATABASE_URL: %w", err)
		}
	}

	migrationDBURL := strings.TrimSpace(getenv("MIGRATION_DATABASE_URL"))
	if migrationDBURL == "" {
		migrationDBURL = dbURL
	} else if cloudEnv == "prod" {
		if err := validateProdDatabaseSSLMode(migrationDBURL); err != nil {
			return nil, fmt.Errorf("invalid MIGRATION_DATABASE_URL: %w", err)
		}
	}

	keyRing, err := crypto.ParseKeyRing(getenv("SESSION_ENC_KEYS"))
	if err != nil {
		return nil, fmt.Errorf("invalid SESSION_ENC_KEYS: %w", err)
	}

	allowedOrigins, err := parseOrigins(getenv("ALLOWED_ORIGINS"), cloudEnv == "prod")
	if err != nil {
		return nil, fmt.Errorf("invalid ALLOWED_ORIGINS: %w", err)
	}

	returnPrefixes, err := parseReturnPrefixes(getenv("ALLOWED_RETURN_PREFIXES"), cloudEnv == "prod")
	if err != nil {
		return nil, fmt.Errorf("invalid ALLOWED_RETURN_PREFIXES: %w", err)
	}

	trustedProxies, err := parseTrustedProxies(getenv("TRUSTED_PROXY_CIDRS"))
	if err != nil {
		return nil, fmt.Errorf("invalid TRUSTED_PROXY_CIDRS: %w", err)
	}

	defaultReturn, err := url.Parse(returnPrefixes[0].Canonical)
	if err != nil {
		return nil, fmt.Errorf("parse default return_to: %w", err)
	}

	deepSeekAPIKey := strings.TrimSpace(getenv("DEEPSEEK_API_KEY"))
	deepSeekBaseURL := DefaultDeepSeekBaseURL
	if rawBase := strings.TrimSpace(getenv("DEEPSEEK_BASE_URL")); rawBase != "" {
		parsedBase, err := parseStrictBaseURL(rawBase, cloudEnv == "prod")
		if err != nil {
			return nil, fmt.Errorf("invalid DEEPSEEK_BASE_URL: %w", err)
		}
		deepSeekBaseURL = parsedBase
	}

	initialCreditsMicro := DefaultInitialCreditsMicro
	if rawCredits := strings.TrimSpace(getenv("CLOUD_INITIAL_CREDITS_MICRO")); rawCredits != "" {
		parsed, err := strconv.ParseInt(rawCredits, 10, 64)
		if err != nil || parsed < 0 {
			return nil, fmt.Errorf("invalid CLOUD_INITIAL_CREDITS_MICRO %q", rawCredits)
		}
		initialCreditsMicro = parsed
	}

	maxConcurrentStreams := DefaultMaxConcurrentLLMStreams
	if rawMax := strings.TrimSpace(getenv("CLOUD_MAX_CONCURRENT_LLM_STREAMS")); rawMax != "" {
		parsed, err := strconv.Atoi(rawMax)
		if err != nil || parsed <= 0 {
			return nil, fmt.Errorf("invalid CLOUD_MAX_CONCURRENT_LLM_STREAMS %q", rawMax)
		}
		maxConcurrentStreams = parsed
	}

	pricingOverrides, err := parseModelPricingOverrides(getenv("CLOUD_LLM_PRICING_JSON"))
	if err != nil {
		return nil, fmt.Errorf("invalid CLOUD_LLM_PRICING_JSON: %w", err)
	}

	rawBlobEndpoint := strings.TrimSpace(getenv("BLOB_S3_ENDPOINT"))
	blobBucket := strings.TrimSpace(getenv("BLOB_S3_BUCKET"))
	blobAccessKey := strings.TrimSpace(getenv("BLOB_S3_ACCESS_KEY_ID"))
	blobSecretKey := strings.TrimSpace(getenv("BLOB_S3_SECRET_ACCESS_KEY"))
	blobRegion := strings.TrimSpace(getenv("BLOB_S3_REGION"))
	if blobRegion == "" {
		blobRegion = DefaultBlobS3Region
	}
	blobForcePathStyle, err := parseBoolDefault(getenv("BLOB_S3_FORCE_PATH_STYLE"), true)
	if err != nil {
		return nil, fmt.Errorf("invalid BLOB_S3_FORCE_PATH_STYLE: %w", err)
	}
	blobEndpoint := ""
	anyBlobSet := rawBlobEndpoint != "" || blobBucket != "" || blobAccessKey != "" || blobSecretKey != ""
	if anyBlobSet {
		if rawBlobEndpoint == "" || blobBucket == "" || blobAccessKey == "" || blobSecretKey == "" {
			return nil, errors.New("BLOB_S3_ENDPOINT, BLOB_S3_BUCKET, BLOB_S3_ACCESS_KEY_ID, and BLOB_S3_SECRET_ACCESS_KEY must all be set together")
		}
		parsedEndpoint, err := parseStrictBaseURL(rawBlobEndpoint, cloudEnv == "prod")
		if err != nil {
			return nil, fmt.Errorf("invalid BLOB_S3_ENDPOINT: %w", err)
		}
		blobEndpoint = parsedEndpoint
	}

	syncMaxFileBytes, err := parsePositiveInt64Default(getenv("CLOUD_SYNC_MAX_FILE_BYTES"), DefaultSyncMaxFileBytes)
	if err != nil {
		return nil, fmt.Errorf("invalid CLOUD_SYNC_MAX_FILE_BYTES: %w", err)
	}
	syncMaxSpaceBytes, err := parsePositiveInt64Default(getenv("CLOUD_SYNC_MAX_SPACE_BYTES"), DefaultSyncMaxSpaceBytes)
	if err != nil {
		return nil, fmt.Errorf("invalid CLOUD_SYNC_MAX_SPACE_BYTES: %w", err)
	}
	syncMaxUserBytes, err := parsePositiveInt64Default(getenv("CLOUD_SYNC_MAX_USER_BYTES"), DefaultSyncMaxUserBytes)
	if err != nil {
		return nil, fmt.Errorf("invalid CLOUD_SYNC_MAX_USER_BYTES: %w", err)
	}
	syncMaxSpacesPerUser, err := parsePositiveIntDefault(getenv("CLOUD_SYNC_MAX_SPACES_PER_USER"), DefaultSyncMaxSpacesPerUser)
	if err != nil {
		return nil, fmt.Errorf("invalid CLOUD_SYNC_MAX_SPACES_PER_USER: %w", err)
	}

	return &Config{
		CloudEnv:                cloudEnv,
		Port:                    port,
		LogLevel:                logLevel,
		DBMaxConns:              dbMaxConns,
		PublicBaseURL:           publicBaseURL,
		SupabaseURL:             supabaseURL,
		SupabasePublishableKey:  supabaseKey,
		DatabaseURL:             dbURL,
		MigrationDatabaseURL:    migrationDBURL,
		KeyRing:                 keyRing,
		AllowedOrigins:          allowedOrigins,
		AllowedReturnPrefixes:   returnPrefixes,
		TrustedProxyPrefixes:    trustedProxies,
		DefaultReturnTo:         defaultReturn,
		InsecureLocalDev:        insecureLocalDev,
		AutoMigrate:             autoMigrate,
		DeepSeekAPIKey:          deepSeekAPIKey,
		DeepSeekBaseURL:         deepSeekBaseURL,
		InitialCreditsMicro:     initialCreditsMicro,
		MaxConcurrentLLMStreams: maxConcurrentStreams,
		ModelPricingOverrides:   pricingOverrides,
		BlobS3Endpoint:          blobEndpoint,
		BlobS3Region:            blobRegion,
		BlobS3Bucket:            blobBucket,
		BlobS3AccessKeyID:       blobAccessKey,
		BlobS3SecretAccessKey:   blobSecretKey,
		BlobS3ForcePathStyle:    blobForcePathStyle,
		SyncMaxFileBytes:        syncMaxFileBytes,
		SyncMaxSpaceBytes:       syncMaxSpaceBytes,
		SyncMaxUserBytes:        syncMaxUserBytes,
		SyncMaxSpacesPerUser:    syncMaxSpacesPerUser,
	}, nil
}

func (c *Config) BlobStoreConfigured() bool {
	return c.BlobS3Endpoint != "" && c.BlobS3Bucket != "" && c.BlobS3AccessKeyID != "" && c.BlobS3SecretAccessKey != ""
}

func (c *Config) SecureCookies() bool {
	return !c.InsecureLocalDev
}

func (c *Config) CallbackURL() string {
	return c.PublicBaseURL + "/v1/auth/callback"
}

func (c *Config) OriginAllowed(origin string) bool {
	if origin == "" {
		return false
	}
	_, ok := c.AllowedOrigins[origin]
	return ok
}

func (c *Config) IsTrustedProxy(addr netip.Addr) bool {
	if !addr.IsValid() {
		return false
	}
	unmapped := addr.Unmap()
	for _, prefix := range c.TrustedProxyPrefixes {
		if prefix.Contains(unmapped) {
			return true
		}
	}
	return false
}

func (c *Config) ValidateReturnTo(raw string) (*url.URL, error) {
	if strings.TrimSpace(raw) == "" {
		copied := *c.DefaultReturnTo
		return &copied, nil
	}
	if len(raw) > MaxReturnToLength {
		return nil, errors.New("return_to exceeds max length")
	}
	if containsDisallowedChars(raw) {
		return nil, errors.New("return_to contains disallowed characters")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil, errors.New("return_to is not a valid URL")
	}
	if !u.IsAbs() || u.Host == "" || u.User != nil {
		return nil, errors.New("return_to must be an absolute URL without credentials")
	}
	scheme := strings.ToLower(u.Scheme)
	if c.CloudEnv == "prod" {
		if scheme != "https" {
			return nil, errors.New("return_to must use https in production")
		}
	} else if scheme != "https" && scheme != "http" {
		return nil, errors.New("return_to must use http or https")
	}
	if u.RawPath != "" {
		return nil, errors.New("return_to must not contain encoded path segments")
	}
	if hasDotPathSegment(u.Path) {
		return nil, errors.New("return_to must not contain dot segments")
	}
	if u.Fragment != "" && !strings.HasPrefix(u.Fragment, "/") {
		return nil, errors.New("return_to fragment must be empty or start with '/'")
	}

	reqHost := strings.ToLower(u.Host)
	reqPath := u.Path
	if reqPath == "" {
		reqPath = "/"
	}
	matched := false
	for _, prefix := range c.AllowedReturnPrefixes {
		if scheme != prefix.Scheme || reqHost != prefix.Host {
			continue
		}
		if reqPath == prefix.PathExact || strings.HasPrefix(reqPath, prefix.PathSlash) {
			matched = true
			break
		}
	}
	if !matched {
		return nil, errors.New("return_to is not in allowlist")
	}

	u.Scheme = scheme
	u.Host = reqHost
	if u.Path == "" {
		u.Path = "/"
	}
	return u, nil
}

func AppendQuery(base *url.URL, key, value string) string {
	copied := *base
	q := copied.Query()
	q.Set(key, value)
	copied.RawQuery = q.Encode()
	return copied.String()
}

func parseBoolDefault(raw string, fallback bool) (bool, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback, nil
	}
	return strconv.ParseBool(trimmed)
}

func parsePositiveInt64Default(raw string, fallback int64) (int64, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback, nil
	}
	parsed, err := strconv.ParseInt(trimmed, 10, 64)
	if err != nil || parsed <= 0 {
		return 0, fmt.Errorf("must be a positive integer, got %q", raw)
	}
	return parsed, nil
}

func parsePositiveIntDefault(raw string, fallback int) (int, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback, nil
	}
	parsed, err := strconv.Atoi(trimmed)
	if err != nil || parsed <= 0 {
		return 0, fmt.Errorf("must be a positive integer, got %q", raw)
	}
	return parsed, nil
}

func parseStrictBaseURL(raw string, requireHTTPS bool) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("value is required")
	}
	u, err := url.Parse(trimmed)
	if err != nil || !u.IsAbs() || u.Host == "" || u.User != nil {
		return "", errors.New("must be an absolute URL without credentials")
	}
	scheme := strings.ToLower(u.Scheme)
	if requireHTTPS {
		if scheme != "https" {
			return "", errors.New("must use https")
		}
	} else if scheme != "https" && scheme != "http" {
		return "", errors.New("must use http or https")
	}
	if u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("must not contain query or fragment")
	}
	u.Scheme = scheme
	u.Host = strings.ToLower(u.Host)
	u.Path = strings.TrimRight(u.Path, "/")
	return u.String(), nil
}

func parseOrigins(raw string, requireHTTPS bool) (map[string]struct{}, error) {
	parts := strings.Split(raw, ",")
	origins := make(map[string]struct{}, len(parts))
	for _, part := range parts {
		item := strings.TrimSpace(part)
		if item == "" {
			continue
		}
		u, err := url.Parse(item)
		if err != nil || !u.IsAbs() || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
			return nil, fmt.Errorf("invalid origin %q", item)
		}
		scheme := strings.ToLower(u.Scheme)
		if requireHTTPS {
			if scheme != "https" {
				return nil, fmt.Errorf("origin %q must use https in production", item)
			}
		} else if scheme != "https" && scheme != "http" {
			return nil, fmt.Errorf("origin %q must use http or https", item)
		}
		canonical := scheme + "://" + strings.ToLower(u.Host)
		origins[canonical] = struct{}{}
	}
	if len(origins) == 0 {
		return nil, errors.New("at least one allowed origin is required")
	}
	return origins, nil
}

func parseReturnPrefixes(raw string, requireHTTPS bool) ([]ReturnPrefix, error) {
	parts := strings.Split(raw, ",")
	prefixes := make([]ReturnPrefix, 0, len(parts))
	for _, part := range parts {
		item := strings.TrimSpace(part)
		if item == "" {
			continue
		}
		if containsDisallowedChars(item) {
			return nil, fmt.Errorf("invalid return prefix %q", item)
		}
		u, err := url.Parse(item)
		if err != nil || !u.IsAbs() || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.RawPath != "" {
			return nil, fmt.Errorf("invalid return prefix %q", item)
		}
		if hasDotPathSegment(u.Path) {
			return nil, fmt.Errorf("return prefix %q contains dot segment", item)
		}
		scheme := strings.ToLower(u.Scheme)
		if requireHTTPS {
			if scheme != "https" {
				return nil, fmt.Errorf("return prefix %q must use https in production", item)
			}
		} else if scheme != "https" && scheme != "http" {
			return nil, fmt.Errorf("return prefix %q must use http or https", item)
		}
		path := u.Path
		if path == "" {
			path = "/"
		}
		pathSlash := path
		if !strings.HasSuffix(pathSlash, "/") {
			pathSlash += "/"
		}
		pathExact := strings.TrimRight(pathSlash, "/")
		if pathExact == "" {
			pathExact = "/"
		}
		host := strings.ToLower(u.Host)
		prefixes = append(prefixes, ReturnPrefix{
			Scheme:    scheme,
			Host:      host,
			PathSlash: pathSlash,
			PathExact: pathExact,
			Canonical: scheme + "://" + host + pathSlash,
		})
	}
	if len(prefixes) == 0 {
		return nil, errors.New("at least one allowed return prefix is required")
	}
	return prefixes, nil
}

func containsDisallowedChars(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c < 0x20 || c == 0x7f || c == '\\' {
			return true
		}
	}
	return false
}

func hasDotPathSegment(path string) bool {
	if path == "" {
		return false
	}
	for _, seg := range strings.Split(path, "/") {
		if seg == "." || seg == ".." {
			return true
		}
	}
	return false
}

func parseTrustedProxies(raw string) ([]netip.Prefix, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	parts := strings.Split(trimmed, ",")
	prefixes := make([]netip.Prefix, 0, len(parts))
	for _, part := range parts {
		item := strings.TrimSpace(part)
		if item == "" {
			continue
		}
		if strings.Contains(item, "/") {
			p, err := netip.ParsePrefix(item)
			if err != nil {
				return nil, fmt.Errorf("invalid CIDR %q: %w", item, err)
			}
			prefixes = append(prefixes, p)
			continue
		}
		addr, err := netip.ParseAddr(item)
		if err != nil {
			return nil, fmt.Errorf("invalid IP %q: %w", item, err)
		}
		addr = addr.Unmap()
		prefixes = append(prefixes, netip.PrefixFrom(addr, addr.BitLen()))
	}
	return prefixes, nil
}

func validateProdDatabaseSSLMode(raw string) error {
	mode := extractSSLMode(raw)
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "require", "verify-ca", "verify-full":
		return nil
	default:
		return errors.New("production database URL must set sslmode to require, verify-ca, or verify-full")
	}
}

func extractSSLMode(raw string) string {
	trimmed := strings.TrimSpace(raw)
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "postgres://") || strings.HasPrefix(lower, "postgresql://") {
		u, err := url.Parse(trimmed)
		if err != nil {
			return ""
		}
		vals := u.Query()["sslmode"]
		if len(vals) == 0 {
			return ""
		}
		return vals[len(vals)-1]
	}
	last := ""
	for _, field := range strings.Fields(trimmed) {
		k, v, ok := strings.Cut(field, "=")
		if !ok {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(k), "sslmode") {
			last = strings.Trim(strings.TrimSpace(v), `'"`)
		}
	}
	return last
}

func parseModelPricingOverrides(raw string) (map[string]ModelPricingOverride, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	var parsed map[string]ModelPricingOverride
	if err := json.Unmarshal([]byte(trimmed), &parsed); err != nil {
		return nil, err
	}
	for modelID, override := range parsed {
		if strings.TrimSpace(modelID) == "" {
			return nil, errors.New("model id must not be empty")
		}
		if override.InputMissMicroPer1M < 0 || override.InputHitMicroPer1M < 0 || override.OutputMicroPer1M < 0 {
			return nil, fmt.Errorf("pricing rates for %q must be non-negative", modelID)
		}
		if override.MaxTokensCap < 0 {
			return nil, fmt.Errorf("maxTokensCap for %q must be non-negative", modelID)
		}
	}
	return parsed, nil
}

func parseLogLevel(raw string) (slog.Level, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "info":
		return slog.LevelInfo, nil
	case "debug":
		return slog.LevelDebug, nil
	case "warn", "warning":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	default:
		return slog.LevelInfo, fmt.Errorf("unsupported level %q (expected debug, info, warn, or error)", raw)
	}
}

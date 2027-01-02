package config

import (
	"bytes"
	"encoding/base64"
	"log/slog"
	"strings"
	"testing"
)

func baseEnv(overrides map[string]string) func(string) string {
	key := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))
	env := map[string]string{
		"CLOUD_ENV":                "dev",
		"PORT":                     "8787",
		"PUBLIC_BASE_URL":          "https://api-dev.spherse.mengru.work",
		"SUPABASE_URL":             "https://xgqluspkzcacfaazuynl.supabase.co",
		"SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test",
		"DATABASE_URL":             "postgres://user:pass@localhost:6543/postgres",
		"SESSION_ENC_KEYS":         "v1:" + key,
		"ALLOWED_ORIGINS":          "https://spherse.mengru.work,http://localhost:5173",
		"ALLOWED_RETURN_PREFIXES":  "https://spherse.mengru.work/dev/browser/,http://localhost:5173/",
	}
	for k, v := range overrides {
		env[k] = v
	}
	return func(k string) string {
		return env[k]
	}
}

func TestLoadProdRejectsInsecureLocalDev(t *testing.T) {
	_, err := Load(baseEnv(map[string]string{
		"CLOUD_ENV":               "prod",
		"INSECURE_LOCAL_DEV":      "true",
		"ALLOWED_ORIGINS":         "https://spherse.mengru.work",
		"ALLOWED_RETURN_PREFIXES": "https://spherse.mengru.work/browser/",
	}))
	if err == nil {
		t.Fatal("expected error when INSECURE_LOCAL_DEV=true in prod")
	}
}

func TestLoadProdRejectsHTTPOriginsAndReturnPrefixes(t *testing.T) {
	if _, err := Load(baseEnv(map[string]string{
		"CLOUD_ENV":               "prod",
		"ALLOWED_ORIGINS":         "http://spherse.mengru.work",
		"ALLOWED_RETURN_PREFIXES": "https://spherse.mengru.work/browser/",
	})); err == nil {
		t.Fatal("expected prod to reject http ALLOWED_ORIGINS")
	}
	if _, err := Load(baseEnv(map[string]string{
		"CLOUD_ENV":               "prod",
		"ALLOWED_ORIGINS":         "https://spherse.mengru.work",
		"ALLOWED_RETURN_PREFIXES": "http://spherse.mengru.work/browser/",
	})); err == nil {
		t.Fatal("expected prod to reject http ALLOWED_RETURN_PREFIXES")
	}
}

func TestValidateReturnToSecurityCases(t *testing.T) {
	cfg, err := Load(baseEnv(map[string]string{
		"CLOUD_ENV":               "prod",
		"DATABASE_URL":            "postgres://user:pass@db.example.com:6543/postgres?sslmode=require",
		"ALLOWED_ORIGINS":         "https://spherse.mengru.work",
		"ALLOWED_RETURN_PREFIXES": "https://spherse.mengru.work/dev/browser/",
	}))
	if err != nil {
		t.Fatalf("load config: %v", err)
	}

	validCases := []string{
		"",
		"https://spherse.mengru.work/dev/browser",
		"https://spherse.mengru.work/dev/browser/",
		"https://spherse.mengru.work/dev/browser/#/project/abc",
		"https://spherse.mengru.work/dev/browser/?foo=1#/project/abc",
	}
	for _, raw := range validCases {
		if _, err := cfg.ValidateReturnTo(raw); err != nil {
			t.Errorf("expected valid return_to %q, got err: %v", raw, err)
		}
	}

	invalidCases := []string{
		"https://evil.example/dev/browser/",
		"https://spherse.mengru.work/dev/browser-evil/",
		"https://spherse.mengru.work/dev/browser/../../evil",
		"https://spherse.mengru.work/dev/browser/./evil",
		"https://spherse.mengru.work/dev/browser/%2e%2e/evil",
		"https://user:pass@spherse.mengru.work/dev/browser/",
		"http://spherse.mengru.work/dev/browser/",
		"javascript:alert(1)",
		"//evil.example/dev/browser/",
		"https://spherse.mengru.work/dev/browser/#evil-no-slash",
		"https://spherse.mengru.work/dev/browser/\\evil",
		"https://spherse.mengru.work/dev/browser/\r\nX-Inject: 1",
		"https://spherse.mengru.work/dev/browser/#/" + strings.Repeat("a", MaxReturnToLength),
	}
	for _, raw := range invalidCases {
		if _, err := cfg.ValidateReturnTo(raw); err == nil {
			t.Errorf("expected invalid return_to %q to be rejected", raw)
		}
	}
}

func TestValidateReturnToRootPrefixCases(t *testing.T) {
	cfg, err := Load(baseEnv(map[string]string{
		"CLOUD_ENV":               "dev",
		"ALLOWED_ORIGINS":         "https://dev.spherse.app,http://localhost:5173",
		"ALLOWED_RETURN_PREFIXES": "https://dev.spherse.app/,http://localhost:5173/",
	}))
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.DefaultReturnTo.String() != "https://dev.spherse.app/" {
		t.Fatalf("expected DefaultReturnTo https://dev.spherse.app/, got %q", cfg.DefaultReturnTo.String())
	}

	validCases := []string{
		"",
		"https://dev.spherse.app",
		"https://dev.spherse.app/",
		"https://dev.spherse.app/#/project/abc",
		"https://dev.spherse.app/?foo=1#/project/abc",
		"http://localhost:5173/",
	}
	for _, raw := range validCases {
		if _, err := cfg.ValidateReturnTo(raw); err != nil {
			t.Errorf("expected valid return_to %q, got err: %v", raw, err)
		}
	}

	invalidCases := []string{
		"https://spherse.mengru.work/dev/browser/",
		"https://dev.spherse.app.evil.com/",
		"http://dev.spherse.app/",
		"https://dev.spherse.app/../evil",
		"https://dev.spherse.app/#evil-no-slash",
	}
	for _, raw := range invalidCases {
		if _, err := cfg.ValidateReturnTo(raw); err == nil {
			t.Errorf("expected invalid return_to %q to be rejected", raw)
		}
	}
}

func TestAppendQueryPreservesExistingQueryAndFragment(t *testing.T) {
	cfg, err := Load(baseEnv(nil))
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	u, err := cfg.ValidateReturnTo("https://spherse.mengru.work/dev/browser/?tab=1#/project/p1")
	if err != nil {
		t.Fatalf("validate return_to: %v", err)
	}
	got := AppendQuery(u, "auth", "signed_in")
	want := "https://spherse.mengru.work/dev/browser/?auth=signed_in&tab=1#/project/p1"
	if got != want {
		t.Fatalf("expected %q, got %q", want, got)
	}
}

func TestLoadProdEnforcesDatabaseSSLMode(t *testing.T) {
	badURLs := []string{
		"postgres://user:pass@db.example.com:6543/postgres",
		"postgres://user:pass@db.example.com:6543/postgres?sslmode=disable",
		"postgres://user:pass@db.example.com:6543/postgres?sslmode=prefer",
		"postgres://user:pass@db.example.com:6543/postgres?sslmode=require&sslmode=disable",
		"POSTGRES://user:pass@db.example.com:6543/postgres?sslmode=disable",
		"host=db.example.com port=6543 dbname=postgres sslmode=allow",
		"host=db.example.com port=6543 dbname=postgres sslmode=require sslmode=disable",
	}
	for _, dbURL := range badURLs {
		if _, err := Load(baseEnv(map[string]string{
			"CLOUD_ENV":               "prod",
			"DATABASE_URL":            dbURL,
			"ALLOWED_ORIGINS":         "https://spherse.mengru.work",
			"ALLOWED_RETURN_PREFIXES": "https://spherse.mengru.work/browser/",
		})); err == nil {
			t.Errorf("expected prod to reject DATABASE_URL %q", dbURL)
		}
	}

	goodURLs := []string{
		"postgres://user:pass@db.example.com:6543/postgres?sslmode=require",
		"postgresql://user:pass@db.example.com:6543/postgres?sslmode=verify-full",
		"host=db.example.com port=6543 dbname=postgres sslmode=verify-ca",
	}
	for _, dbURL := range goodURLs {
		if _, err := Load(baseEnv(map[string]string{
			"CLOUD_ENV":               "prod",
			"DATABASE_URL":            dbURL,
			"ALLOWED_ORIGINS":         "https://spherse.mengru.work",
			"ALLOWED_RETURN_PREFIXES": "https://spherse.mengru.work/browser/",
		})); err != nil {
			t.Errorf("expected prod to accept DATABASE_URL %q, got err: %v", dbURL, err)
		}
	}
}

func TestLoadRejectsNegativePricingRates(t *testing.T) {
	if _, err := Load(baseEnv(map[string]string{
		"CLOUD_LLM_PRICING_JSON": `{"deepseek-flash":{"outputMicroPer1M":-1}}`,
	})); err == nil {
		t.Fatal("expected negative pricing rate to be rejected")
	}
}

func TestLoadLogLevelAndDBMaxConns(t *testing.T) {
	cfg, err := Load(baseEnv(nil))
	if err != nil {
		t.Fatalf("load default config: %v", err)
	}
	if cfg.LogLevel != slog.LevelInfo {
		t.Fatalf("expected default LogLevel=INFO, got %v", cfg.LogLevel)
	}
	if cfg.DBMaxConns != DefaultDBMaxConns {
		t.Fatalf("expected default DBMaxConns=%d, got %d", DefaultDBMaxConns, cfg.DBMaxConns)
	}

	cfg, err = Load(baseEnv(map[string]string{
		"LOG_LEVEL":          "DEBUG",
		"CLOUD_DB_MAX_CONNS": "4",
	}))
	if err != nil {
		t.Fatalf("load custom log/db config: %v", err)
	}
	if cfg.LogLevel != slog.LevelDebug || cfg.DBMaxConns != 4 {
		t.Fatalf("unexpected custom config: level=%v conns=%d", cfg.LogLevel, cfg.DBMaxConns)
	}

	if _, err := Load(baseEnv(map[string]string{"LOG_LEVEL": "verbose"})); err == nil {
		t.Fatal("expected invalid LOG_LEVEL to be rejected")
	}
	if _, err := Load(baseEnv(map[string]string{"CLOUD_DB_MAX_CONNS": "0"})); err == nil {
		t.Fatal("expected CLOUD_DB_MAX_CONNS=0 to be rejected")
	}
	if _, err := Load(baseEnv(map[string]string{"CLOUD_DB_MAX_CONNS": "101"})); err == nil {
		t.Fatal("expected CLOUD_DB_MAX_CONNS=101 to be rejected")
	}
}

func TestLoadBlobAndSyncConfig(t *testing.T) {
	cfg, err := Load(baseEnv(nil))
	if err != nil {
		t.Fatalf("load default: %v", err)
	}
	if cfg.BlobStoreConfigured() {
		t.Fatal("expected BlobStoreConfigured=false by default")
	}
	if cfg.SyncMaxFileBytes != DefaultSyncMaxFileBytes || cfg.SyncMaxSpaceBytes != DefaultSyncMaxSpaceBytes || cfg.SyncMaxUserBytes != DefaultSyncMaxUserBytes || cfg.SyncMaxSpacesPerUser != DefaultSyncMaxSpacesPerUser {
		t.Fatalf("unexpected default sync quotas: %+v", cfg)
	}

	if _, err := Load(baseEnv(map[string]string{
		"BLOB_S3_ENDPOINT": "https://acct.r2.cloudflarestorage.com",
	})); err == nil {
		t.Fatal("expected partial blob config to fail")
	}

	cfg, err = Load(baseEnv(map[string]string{
		"BLOB_S3_ENDPOINT":               "https://acct.r2.cloudflarestorage.com/",
		"BLOB_S3_BUCKET":                 "spherse-sync-dev",
		"BLOB_S3_ACCESS_KEY_ID":          "key1",
		"BLOB_S3_SECRET_ACCESS_KEY":      "sec1",
		"BLOB_S3_REGION":                 "auto",
		"BLOB_S3_FORCE_PATH_STYLE":       "true",
		"CLOUD_SYNC_MAX_FILE_BYTES":      "1048576",
		"CLOUD_SYNC_MAX_SPACE_BYTES":     "10485760",
		"CLOUD_SYNC_MAX_USER_BYTES":      "20971520",
		"CLOUD_SYNC_MAX_SPACES_PER_USER": "5",
	}))
	if err != nil {
		t.Fatalf("load full blob config: %v", err)
	}
	if !cfg.BlobStoreConfigured() || cfg.BlobS3Endpoint != "https://acct.r2.cloudflarestorage.com" {
		t.Fatalf("unexpected blob config: %+v", cfg)
	}
	if cfg.SyncMaxFileBytes != 1048576 || cfg.SyncMaxSpacesPerUser != 5 {
		t.Fatalf("unexpected custom sync quotas: %+v", cfg)
	}

	if _, err := Load(baseEnv(map[string]string{
		"CLOUD_ENV":                 "prod",
		"DATABASE_URL":              "postgres://u:p@db.example.com:6543/postgres?sslmode=require",
		"ALLOWED_ORIGINS":           "https://spherse.app",
		"ALLOWED_RETURN_PREFIXES":   "https://spherse.app/",
		"BLOB_S3_ENDPOINT":          "http://insecure.r2.local",
		"BLOB_S3_BUCKET":            "b",
		"BLOB_S3_ACCESS_KEY_ID":     "k",
		"BLOB_S3_SECRET_ACCESS_KEY": "s",
	})); err == nil {
		t.Fatal("expected prod to reject non-HTTPS BLOB_S3_ENDPOINT")
	}
}

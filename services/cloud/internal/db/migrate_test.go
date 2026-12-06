package db

import (
	"io/fs"
	"strings"
	"testing"
)

func TestEmbeddedMigrationsContainSecurityControls(t *testing.T) {
	raw, err := fs.ReadFile(migrationFiles, "migrations/0001_init_cloud_sessions.sql")
	if err != nil {
		t.Fatalf("read embedded migration: %v", err)
	}
	sql := string(raw)
	required := []string{
		"CREATE SCHEMA IF NOT EXISTS cloud",
		"REVOKE ALL ON SCHEMA cloud FROM PUBLIC",
		"CREATE TABLE IF NOT EXISTS cloud.sessions",
		"refreshing_until",
		"ENABLE ROW LEVEL SECURITY",
	}
	for _, needle := range required {
		if !strings.Contains(sql, needle) {
			t.Errorf("migration missing required clause %q", needle)
		}
	}
}

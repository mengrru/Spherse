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

	rawCredits, err := fs.ReadFile(migrationFiles, "migrations/0002_init_cloud_credits.sql")
	if err != nil {
		t.Fatalf("read credits migration: %v", err)
	}
	creditsSQL := string(rawCredits)
	requiredCredits := []string{
		"CREATE TABLE IF NOT EXISTS cloud.credit_accounts",
		"CREATE TABLE IF NOT EXISTS cloud.credit_reservations",
		"CREATE TABLE IF NOT EXISTS cloud.credit_ledger",
		"uq_cloud_credit_ledger_type_ref",
		"REVOKE ALL ON ALL SEQUENCES IN SCHEMA cloud FROM PUBLIC",
		"ALTER TABLE cloud.credit_accounts ENABLE ROW LEVEL SECURITY",
		"ALTER TABLE cloud.credit_reservations ENABLE ROW LEVEL SECURITY",
		"ALTER TABLE cloud.credit_ledger ENABLE ROW LEVEL SECURITY",
	}
	for _, needle := range requiredCredits {
		if !strings.Contains(creditsSQL, needle) {
			t.Errorf("credits migration missing required clause %q", needle)
		}
	}
}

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

	rawSync, err := fs.ReadFile(migrationFiles, "migrations/0003_init_cloud_sync.sql")
	if err != nil {
		t.Fatalf("read sync migration: %v", err)
	}
	syncSQL := string(rawSync)
	requiredSync := []string{
		"CREATE TABLE IF NOT EXISTS cloud.spaces",
		"CREATE TABLE IF NOT EXISTS cloud.space_members",
		"CREATE TABLE IF NOT EXISTS cloud.blobs",
		"CREATE TABLE IF NOT EXISTS cloud.blob_gc_queue",
		"CREATE TABLE IF NOT EXISTS cloud.space_files",
		"CREATE TABLE IF NOT EXISTS cloud.space_revisions",
		"uq_cloud_space_files_live_lower_path",
		"idx_cloud_space_files_live_lower_pattern",
		"uq_cloud_space_revisions_idempotency",
		"REVOKE ALL ON ALL SEQUENCES IN SCHEMA cloud FROM PUBLIC",
		"ALTER TABLE cloud.spaces ENABLE ROW LEVEL SECURITY",
		"ALTER TABLE cloud.space_members ENABLE ROW LEVEL SECURITY",
		"ALTER TABLE cloud.blobs ENABLE ROW LEVEL SECURITY",
		"ALTER TABLE cloud.blob_gc_queue ENABLE ROW LEVEL SECURITY",
		"ALTER TABLE cloud.space_files ENABLE ROW LEVEL SECURITY",
		"ALTER TABLE cloud.space_revisions ENABLE ROW LEVEL SECURITY",
	}
	for _, needle := range requiredSync {
		if !strings.Contains(syncSQL, needle) {
			t.Errorf("sync migration missing required clause %q", needle)
		}
	}
}

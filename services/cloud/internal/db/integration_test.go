//go:build integration

package db_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
	"github.com/mengrru/Spherse/services/cloud/internal/db"
	"github.com/mengrru/Spherse/services/cloud/internal/session"
)

func TestPostgresMigrationsAndSessionStoreLifecycle(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("new pool: %v", err)
	}
	defer pool.Close()

	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatalf("first migrate: %v", err)
	}
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatalf("idempotent migrate: %v", err)
	}

	store := session.NewPostgresStore(pool)
	sid, _ := crypto.RandomBase64URL(32)
	idHash := crypto.SHA256Bytes(sid)
	email := "integration@example.com"

	rec := session.SessionRecord{
		IDHash:          idHash,
		UserID:          "11111111-1111-1111-1111-111111111111",
		Email:           &email,
		Provider:        "github",
		AccessTokenEnc:  []byte("enc-at-1"),
		RefreshTokenEnc: []byte("enc-rt-1"),
		AccessExpiresAt: time.Now().Add(5 * time.Minute),
		SessionTTL:      time.Hour,
	}
	if err := store.Insert(ctx, rec); err != nil {
		t.Fatalf("insert: %v", err)
	}
	defer func() {
		_, _ = store.DeleteReturning(ctx, idHash)
	}()

	loaded, err := store.Get(ctx, idHash)
	if err != nil || loaded.UserID != rec.UserID {
		t.Fatalf("get failed: loaded=%+v err=%v", loaded, err)
	}

	leased, acquired, err := store.AcquireRefreshLease(ctx, idHash, 15*time.Second)
	if err != nil || !acquired || leased == nil {
		t.Fatalf("first lease acquisition failed: acquired=%v err=%v", acquired, err)
	}
	_, acquired2, err := store.AcquireRefreshLease(ctx, idHash, 15*time.Second)
	if err != nil || acquired2 {
		t.Fatalf("second concurrent lease must not succeed: acquired=%v err=%v", acquired2, err)
	}

	updatedWrong, err := store.UpdateRefreshed(ctx, idHash, []byte("wrong-rt"), session.RefreshedUpdate{
		AccessTokenEnc:  []byte("enc-at-2"),
		RefreshTokenEnc: []byte("enc-rt-2"),
		AccessExpiresAt: time.Now().Add(time.Hour),
		SessionTTL:      time.Hour,
	})
	if err != nil || updatedWrong {
		t.Fatalf("CAS mismatch must not update: updated=%v err=%v", updatedWrong, err)
	}

	updated, err := store.UpdateRefreshed(ctx, idHash, []byte("enc-rt-1"), session.RefreshedUpdate{
		AccessTokenEnc:  []byte("enc-at-2"),
		RefreshTokenEnc: []byte("enc-rt-2"),
		AccessExpiresAt: time.Now().Add(time.Hour),
		SessionTTL:      time.Hour,
		Email:           &email,
	})
	if err != nil || !updated {
		t.Fatalf("CAS update failed: updated=%v err=%v", updated, err)
	}

	if err := store.TouchLastSeen(ctx, idHash); err != nil {
		t.Fatalf("touch last_seen_at: %v", err)
	}

	deleted, err := store.DeleteReturning(ctx, idHash)
	if err != nil || string(deleted.AccessTokenEnc) != "enc-at-2" {
		t.Fatalf("delete returning failed: deleted=%+v err=%v", deleted, err)
	}
	if _, err := store.Get(ctx, idHash); !errors.Is(err, session.ErrNotFound) {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
}

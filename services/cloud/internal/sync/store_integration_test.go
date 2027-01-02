//go:build integration

package sync

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
	"github.com/mengrru/Spherse/services/cloud/internal/db"
)

func TestPostgresSyncLifecycleCASCollisionsQuotaAndGC(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := db.NewPool(ctx, dsn)
	if err != nil {
		t.Fatalf("new pool: %v", err)
	}
	defer pool.Close()

	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	userA, err := crypto.NewUUIDv4()
	if err != nil {
		t.Fatalf("uuid userA: %v", err)
	}
	userB, err := crypto.NewUUIDv4()
	if err != nil {
		t.Fatalf("uuid userB: %v", err)
	}

	blobs := newFakeBlobStore()
	store := NewPostgresStore(pool)
	svc := NewService(ServiceOptions{
		Store: store,
		Blobs: blobs,
		Quota: QuotaConfig{
			MaxFileBytes:           1024,
			MaxSpaceBytes:          2048,
			MaxUserBytes:           2048,
			MaxSpacesPerUser:       2,
			MaxPendingBytesPerSpc:  1024,
			MaxPendingBlobsPerSpc:  10,
			MaxActiveFilesPerSpace: 100,
		},
		PendingBlobTTL:  10 * time.Millisecond,
		UnreferencedTTL: 10 * time.Millisecond,
		DeletedSpaceTTL: 10 * time.Millisecond,
	})

	sp, err := svc.CreateSpace(ctx, userA, "My Workspace")
	if err != nil {
		t.Fatalf("create space: %v", err)
	}

	if _, err := svc.GetSpace(ctx, userB, sp.ID); !errors.Is(err, ErrSpaceNotFound) {
		t.Fatalf("expected non-member ErrSpaceNotFound, got %v", err)
	}

	h1 := shaHex("hello world")
	h2 := shaHex("updated content 123")
	emptySHA := EmptyFileSHA256

	presignRes, err := svc.PresignUpload(ctx, userA, sp.ID, []PresignUploadItem{
		{SHA256: h1, SizeBytes: int64(len("hello world"))},
	})
	if err != nil || len(presignRes.Results) != 1 || presignRes.Results[0].Status != "upload" {
		t.Fatalf("presign upload 1 failed: %+v err=%v", presignRes, err)
	}
	recMap, err := store.GetBlobsBySHA(ctx, sp.ID, []string{h1})
	if err != nil || len(recMap) != 1 {
		t.Fatalf("get blob 1: %v", err)
	}
	blobs.objects[recMap[h1].StorageKey] = int64(len("hello world"))

	c1, err := svc.Commit(ctx, userA, sp.ID, CommitRequest{
		BaseRevision:   0,
		IdempotencyKey: "commit-1",
		DeviceID:       "dev-a",
		Ops: []CommitOp{
			{Op: OpUpsert, Path: "notes/Notes.md", SHA256: &h1, SizeBytes: int64(len("hello world"))},
			{Op: OpUpsert, Path: "empty.txt", SHA256: &emptySHA, SizeBytes: 0},
		},
	})
	if err != nil || c1.Revision != 1 || c1.IdempotentReplay {
		t.Fatalf("commit 1 failed: %+v err=%v", c1, err)
	}

	c1Replay, err := svc.Commit(ctx, userA, sp.ID, CommitRequest{
		BaseRevision:   0,
		IdempotencyKey: "commit-1",
		DeviceID:       "dev-a",
		Ops: []CommitOp{
			{Op: OpUpsert, Path: "notes/Notes.md", SHA256: &h1, SizeBytes: int64(len("hello world"))},
			{Op: OpUpsert, Path: "empty.txt", SHA256: &emptySHA, SizeBytes: 0},
		},
	})
	if err != nil || !c1Replay.IdempotentReplay || c1Replay.Revision != 1 {
		t.Fatalf("idempotent replay failed: %+v err=%v", c1Replay, err)
	}

	if _, err := svc.Commit(ctx, userA, sp.ID, CommitRequest{
		BaseRevision:   0,
		IdempotencyKey: "commit-1",
		DeviceID:       "dev-a",
		Ops:            []CommitOp{{Op: OpDelete, Path: "empty.txt"}},
	}); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("expected ErrIdempotencyConflict, got %v", err)
	}

	if _, err := svc.Commit(ctx, userA, sp.ID, CommitRequest{
		BaseRevision:   1,
		IdempotencyKey: "case-clash",
		DeviceID:       "dev-a",
		Ops:            []CommitOp{{Op: OpUpsert, Path: "notes/notes.md", SHA256: &emptySHA, SizeBytes: 0}},
	}); !errors.Is(err, ErrPathCaseConflict) {
		t.Fatalf("expected ErrPathCaseConflict, got %v", err)
	}

	if _, err := svc.Commit(ctx, userA, sp.ID, CommitRequest{
		BaseRevision:   1,
		IdempotencyKey: "prefix-clash",
		DeviceID:       "dev-a",
		Ops:            []CommitOp{{Op: OpUpsert, Path: "notes", SHA256: &emptySHA, SizeBytes: 0}},
	}); !errors.Is(err, ErrPathPrefixConflict) {
		t.Fatalf("expected ErrPathPrefixConflict for ancestor dir, got %v", err)
	}

	if _, err := svc.Commit(ctx, userA, sp.ID, CommitRequest{
		BaseRevision:   1,
		IdempotencyKey: "case-rename",
		DeviceID:       "dev-a",
		Ops: []CommitOp{
			{Op: OpDelete, Path: "notes/Notes.md"},
			{Op: OpUpsert, Path: "notes/notes.md", SHA256: &h1, SizeBytes: int64(len("hello world"))},
		},
	}); err != nil {
		t.Fatalf("expected delete-before-upsert case-only rename to succeed, got %v", err)
	}

	presign2, err := svc.PresignUpload(ctx, userA, sp.ID, []PresignUploadItem{
		{SHA256: h1, SizeBytes: int64(len("hello world"))},
		{SHA256: h2, SizeBytes: int64(len("updated content 123"))},
	})
	if err != nil || presign2.Results[0].Status != "exists" || presign2.Results[1].Status != "upload" {
		t.Fatalf("unexpected dedup presign2: %+v err=%v", presign2, err)
	}
	recMap2, _ := store.GetBlobsBySHA(ctx, sp.ID, []string{h2})
	blobs.objects[recMap2[h2].StorageKey] = int64(len("updated content 123"))

	var wg sync.WaitGroup
	var mu sync.Mutex
	succeeded := 0
	conflicted := 0
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, cErr := svc.Commit(ctx, userA, sp.ID, CommitRequest{
				BaseRevision:   2,
				IdempotencyKey: fmt.Sprintf("race-%d", idx),
				DeviceID:       fmt.Sprintf("dev-%d", idx),
				Ops:            []CommitOp{{Op: OpUpsert, Path: "notes/notes.md", SHA256: &h2, SizeBytes: int64(len("updated content 123"))}},
			})
			mu.Lock()
			defer mu.Unlock()
			var revErr *RevisionConflictError
			if cErr == nil {
				succeeded++
			} else if errors.As(cErr, &revErr) {
				conflicted++
			} else {
				t.Errorf("unexpected race commit error: %v", cErr)
			}
		}(i)
	}
	wg.Wait()
	if succeeded != 1 || conflicted != 3 {
		t.Fatalf("expected 1 winner and 3 revision conflicts, got succeeded=%d conflicted=%d", succeeded, conflicted)
	}

	page1, err := svc.GetChanges(ctx, userA, sp.ID, 0, 1, "")
	if err != nil || !page1.HasMore || page1.NextCursor == nil || len(page1.Entries) != 1 {
		t.Fatalf("unexpected page1: %+v err=%v", page1, err)
	}
	page2, err := svc.GetChanges(ctx, userA, sp.ID, 0, 10, *page1.NextCursor)
	if err != nil || page2.HasMore || len(page2.Entries) < 1 {
		t.Fatalf("unexpected page2: %+v err=%v", page2, err)
	}

	time.Sleep(25 * time.Millisecond)
	svc.RunGCOnce(ctx)
	if len(blobs.deleted) < 1 {
		t.Fatalf("expected unreferenced h1 blob to be GC'd, deleted=%v", blobs.deleted)
	}

	if err := svc.DeleteSpace(ctx, userA, sp.ID); err != nil {
		t.Fatalf("soft delete space: %v", err)
	}
	time.Sleep(25 * time.Millisecond)
	svc.RunGCOnce(ctx)
	if len(blobs.deleted) < 2 {
		t.Fatalf("expected deleted space h2 blob to be GC'd, deleted=%v", blobs.deleted)
	}
}

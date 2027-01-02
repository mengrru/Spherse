package sync

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/blobstore"
)

type fakeBlobStore struct {
	mu      sync.Mutex
	objects map[string]int64
	deleted []string
	headErr error
}

func newFakeBlobStore() *fakeBlobStore {
	return &fakeBlobStore{objects: make(map[string]int64)}
}

func (f *fakeBlobStore) PresignPut(_ context.Context, key string, sizeBytes int64, sha256Hex string, ttl time.Duration) (blobstore.PutPresignResult, error) {
	return blobstore.PutPresignResult{
		URL:    "https://r2.test/put/" + key,
		Method: "PUT",
		Headers: map[string]string{
			"Content-Type":          "application/octet-stream",
			"x-amz-checksum-sha256": sha256Hex,
		},
		ExpiresAt: time.Unix(1800000000, 0).UTC().Add(ttl),
	}, nil
}

func (f *fakeBlobStore) PresignGet(_ context.Context, key string, ttl time.Duration) (string, time.Time, error) {
	return "https://r2.test/get/" + key, time.Unix(1800000000, 0).UTC().Add(ttl), nil
}

func (f *fakeBlobStore) Head(_ context.Context, key string) (int64, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.headErr != nil {
		return 0, false, f.headErr
	}
	sz, ok := f.objects[key]
	return sz, ok, nil
}

func (f *fakeBlobStore) Delete(_ context.Context, key string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.objects, key)
	f.deleted = append(f.deleted, key)
	return nil
}

type stubStore struct {
	access           SpaceAccess
	accessErr        error
	blobs            map[string]BlobRecord
	idempotencyMatch *IdempotencyMatch
	prepared         []PreparedUpload
	prepareErr       error
	commitRes        CommitResult
	commitErr        error
	lastCommitIn     *CommitStoreInput
	gcQueue          []GCQueueItem
	deletedQueue     []int64
	sweptCount       int
}

func (s *stubStore) ListSpaces(_ context.Context, _ string, _ QuotaConfig) (ListSpacesResult, error) {
	return ListSpacesResult{}, nil
}
func (s *stubStore) CreateSpace(_ context.Context, _, spaceID, name string, _ QuotaConfig) (SpaceSummary, error) {
	return SpaceSummary{ID: spaceID, Name: name, Role: RoleOwner}, nil
}
func (s *stubStore) GetSpace(_ context.Context, _, spaceID string, _ QuotaConfig) (GetSpaceResult, error) {
	return GetSpaceResult{Space: SpaceSummary{ID: spaceID, Role: RoleOwner}}, nil
}
func (s *stubStore) SoftDeleteSpace(_ context.Context, _, _ string) error { return nil }
func (s *stubStore) GetSpaceAccess(_ context.Context, _, _ string) (SpaceAccess, error) {
	return s.access, s.accessErr
}
func (s *stubStore) GetChanges(_ context.Context, _, _ string, _ int64, _ int, _ string) (ChangesResult, error) {
	return ChangesResult{}, nil
}
func (s *stubStore) PreparePresignUploads(_ context.Context, _, _ string, _ []PresignUploadItem, newKeyFn func(string) (string, error), _ QuotaConfig) ([]PreparedUpload, error) {
	if s.prepareErr != nil {
		return nil, s.prepareErr
	}
	if s.prepared != nil {
		return s.prepared, nil
	}
	return nil, nil
}
func (s *stubStore) GetBlobsBySHA(_ context.Context, _ string, shas []string) (map[string]BlobRecord, error) {
	out := make(map[string]BlobRecord)
	for _, sha := range shas {
		if rec, ok := s.blobs[sha]; ok {
			out[sha] = rec
		}
	}
	return out, nil
}
func (s *stubStore) FindCommitByIdempotencyKey(_ context.Context, _, _, _ string) (IdempotencyMatch, bool, error) {
	if s.idempotencyMatch != nil {
		return *s.idempotencyMatch, true, nil
	}
	return IdempotencyMatch{}, false, nil
}
func (s *stubStore) Commit(_ context.Context, in CommitStoreInput) (CommitResult, error) {
	copied := in
	s.lastCommitIn = &copied
	return s.commitRes, s.commitErr
}
func (s *stubStore) SweepExpiredForGC(_ context.Context, _, _, _ time.Time, _ int) (int, error) {
	return s.sweptCount, nil
}
func (s *stubStore) ListGCQueue(_ context.Context, _ int) ([]GCQueueItem, error) {
	return s.gcQueue, nil
}
func (s *stubStore) DeleteGCQueueItem(_ context.Context, id int64) error {
	s.deletedQueue = append(s.deletedQueue, id)
	return nil
}

func shaHex(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

func TestServiceCommitVerifiesPendingBlobsAndRejectsInvalidOps(t *testing.T) {
	spaceID := "11111111-1111-4111-8111-111111111111"
	userID := "22222222-2222-4222-8222-222222222222"
	h1 := shaHex("hello")

	blobs := newFakeBlobStore()
	blobs.objects["spaces/"+spaceID+"/blobs/"+h1[:2]+"/"+h1+"/n1"] = 5

	st := &stubStore{
		access: SpaceAccess{SpaceID: spaceID, BillingOwnerID: userID, Role: RoleOwner},
		blobs: map[string]BlobRecord{
			h1: {SpaceID: spaceID, SHA256: h1, SizeBytes: 5, StorageKey: "spaces/" + spaceID + "/blobs/" + h1[:2] + "/" + h1 + "/n1", State: BlobStatePending},
		},
		commitRes: CommitResult{Revision: 1, HeadRevision: 1, StorageBytes: 5},
	}
	svc := NewService(ServiceOptions{Store: st, Blobs: blobs})

	res, err := svc.Commit(context.Background(), userID, spaceID, CommitRequest{
		BaseRevision:   0,
		IdempotencyKey: "idem-1",
		DeviceID:       "dev-1",
		Ops: []CommitOp{
			{Op: OpUpsert, Path: "notes/a.md", SHA256: &h1, SizeBytes: 5},
		},
	})
	if err != nil {
		t.Fatalf("commit failed: %v", err)
	}
	if res.Revision != 1 || st.lastCommitIn == nil || st.lastCommitIn.VerifiedPending[h1] != "spaces/"+spaceID+"/blobs/"+h1[:2]+"/"+h1+"/n1" {
		t.Fatalf("expected pending blob verified and passed into tx, got res=%+v in=%+v", res, st.lastCommitIn)
	}

	negRev := int64(-1)
	if _, err := svc.Commit(context.Background(), userID, spaceID, CommitRequest{
		BaseRevision:   1,
		IdempotencyKey: "idem-neg-exp",
		DeviceID:       "dev-1",
		Ops:            []CommitOp{{Op: OpDelete, Path: "notes/a.md", ExpectedRevision: &negRev}},
	}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("expected ErrInvalidArgument for negative expectedRevision, got %v", err)
	}

	if _, err := svc.Commit(context.Background(), userID, spaceID, CommitRequest{
		BaseRevision:   1,
		IdempotencyKey: "idem-2",
		DeviceID:       "dev-1",
		Ops: []CommitOp{
			{Op: OpUpsert, Path: "foo", SHA256: &h1, SizeBytes: 5},
			{Op: OpUpsert, Path: "foo/bar.md", SHA256: &h1, SizeBytes: 5},
		},
	}); !errors.Is(err, ErrPathPrefixConflict) {
		t.Fatalf("expected ErrPathPrefixConflict, got %v", err)
	}

	if _, err := svc.Commit(context.Background(), userID, spaceID, CommitRequest{
		BaseRevision:   1,
		IdempotencyKey: "idem-3",
		DeviceID:       "dev-1",
		Ops: []CommitOp{
			{Op: OpUpsert, Path: "Notes.md", SHA256: &h1, SizeBytes: 5},
			{Op: OpUpsert, Path: "notes.md", SHA256: &h1, SizeBytes: 5},
		},
	}); !errors.Is(err, ErrPathCaseConflict) {
		t.Fatalf("expected ErrPathCaseConflict, got %v", err)
	}

	if _, err := svc.Commit(context.Background(), userID, spaceID, CommitRequest{
		BaseRevision:   1,
		IdempotencyKey: "idem-4",
		DeviceID:       "dev-1",
		Ops: []CommitOp{
			{Op: OpUpsert, Path: ".spherse/plugins/evil/index.js", SHA256: &h1, SizeBytes: 5},
		},
	}); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for plugin, got %v", err)
	}
}

func TestServiceCommitRejectsMissingOrWrongSizeBlobOnHead(t *testing.T) {
	spaceID := "11111111-1111-4111-8111-111111111111"
	userID := "22222222-2222-4222-8222-222222222222"
	h1 := shaHex("hello")

	blobs := newFakeBlobStore()
	st := &stubStore{
		access: SpaceAccess{SpaceID: spaceID, BillingOwnerID: userID, Role: RoleEditor},
		blobs: map[string]BlobRecord{
			h1: {SpaceID: spaceID, SHA256: h1, SizeBytes: 5, StorageKey: "k1", State: BlobStatePending},
		},
	}
	svc := NewService(ServiceOptions{Store: st, Blobs: blobs})

	if _, err := svc.Commit(context.Background(), userID, spaceID, CommitRequest{
		BaseRevision:   0,
		IdempotencyKey: "idem-missing",
		DeviceID:       "dev-1",
		Ops:            []CommitOp{{Op: OpUpsert, Path: "a.md", SHA256: &h1, SizeBytes: 5}},
	}); !errors.Is(err, ErrBlobNotUploaded) {
		t.Fatalf("expected ErrBlobNotUploaded, got %v", err)
	}

	blobs.objects["k1"] = 99
	if _, err := svc.Commit(context.Background(), userID, spaceID, CommitRequest{
		BaseRevision:   0,
		IdempotencyKey: "idem-size",
		DeviceID:       "dev-1",
		Ops:            []CommitOp{{Op: OpUpsert, Path: "a.md", SHA256: &h1, SizeBytes: 5}},
	}); !errors.Is(err, ErrBlobSizeMismatch) {
		t.Fatalf("expected ErrBlobSizeMismatch, got %v", err)
	}
}

func TestServicePresignRejectsEmptyBlobAndDrainsGC(t *testing.T) {
	spaceID := "11111111-1111-4111-8111-111111111111"
	userID := "22222222-2222-4222-8222-222222222222"
	blobs := newFakeBlobStore()
	blobs.objects["old-key"] = 10
	st := &stubStore{
		access: SpaceAccess{SpaceID: spaceID, BillingOwnerID: userID, Role: RoleOwner},
		gcQueue: []GCQueueItem{
			{ID: 7, StorageKey: "old-key"},
		},
	}
	svc := NewService(ServiceOptions{Store: st, Blobs: blobs})

	if _, err := svc.PresignUpload(context.Background(), userID, spaceID, []PresignUploadItem{
		{SHA256: EmptyFileSHA256, SizeBytes: 0},
	}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("expected ErrInvalidArgument for 0-byte upload presign, got %v", err)
	}

	if _, err := svc.PresignDownload(context.Background(), userID, spaceID, []string{EmptyFileSHA256}); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("expected ErrInvalidArgument for empty download presign, got %v", err)
	}

	svc.RunGCOnce(context.Background())
	if len(blobs.deleted) != 1 || blobs.deleted[0] != "old-key" {
		t.Fatalf("expected GC to delete old-key, got %v", blobs.deleted)
	}
	if len(st.deletedQueue) != 1 || st.deletedQueue[0] != 7 {
		t.Fatalf("expected GC to ack queue item 7, got %v", st.deletedQueue)
	}

	if _, err := svc.CreateSpace(context.Background(), userID, strings.Repeat("a", MaxSpaceNameCodePoints+1)); !errors.Is(err, ErrInvalidArgument) {
		t.Fatalf("expected oversized space name rejected, got %v", err)
	}
}

func TestServiceCommitIdempotencyRunsBeforeBlobLookup(t *testing.T) {
	spaceID := "11111111-1111-4111-8111-111111111111"
	userID := "22222222-2222-4222-8222-222222222222"
	gcBlob := shaHex("already-garbage-collected")
	ops := []CommitOp{{Op: OpUpsert, Path: "a.md", SHA256: &gcBlob, SizeBytes: int64(len("already-garbage-collected"))}}
	reqHash := computeCommitRequestHash(0, nil, ops)

	st := &stubStore{
		access: SpaceAccess{SpaceID: spaceID, BillingOwnerID: userID, Role: RoleOwner},
		blobs:  map[string]BlobRecord{},
		idempotencyMatch: &IdempotencyMatch{
			Revision:     1,
			HeadRevision: 3,
			StorageBytes: 50,
			RequestHash:  reqHash,
		},
	}
	svc := NewService(ServiceOptions{Store: st, Blobs: newFakeBlobStore()})

	res, err := svc.Commit(context.Background(), userID, spaceID, CommitRequest{
		BaseRevision:   0,
		IdempotencyKey: "replay-after-gc",
		DeviceID:       "dev-1",
		Ops:            ops,
	})
	if err != nil || !res.IdempotentReplay || res.Revision != 1 || res.HeadRevision != 3 {
		t.Fatalf("expected idempotent replay before blob lookup, got res=%+v err=%v", res, err)
	}

	if _, err := svc.Commit(context.Background(), userID, spaceID, CommitRequest{
		BaseRevision:   0,
		IdempotencyKey: "replay-after-gc",
		DeviceID:       "dev-1",
		Ops:            []CommitOp{{Op: OpDelete, Path: "a.md"}},
	}); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("expected ErrIdempotencyConflict on payload mismatch, got %v", err)
	}
}

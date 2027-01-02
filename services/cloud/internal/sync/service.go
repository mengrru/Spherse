package sync

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/blobstore"
	"github.com/mengrru/Spherse/services/cloud/internal/crypto"
)

type ServiceOptions struct {
	Store           Store
	Blobs           blobstore.BlobStore
	Quota           QuotaConfig
	PresignPutTTL   time.Duration
	PresignGetTTL   time.Duration
	PendingBlobTTL  time.Duration
	UnreferencedTTL time.Duration
	DeletedSpaceTTL time.Duration
	GCInitialDelay  time.Duration
	GCInterval      time.Duration
	HeadConcurrency int
	HeadTimeout     time.Duration
	Logger          *slog.Logger
	Now             func() time.Time
}

type Service struct {
	store           Store
	blobs           blobstore.BlobStore
	quota           QuotaConfig
	presignPutTTL   time.Duration
	presignGetTTL   time.Duration
	pendingBlobTTL  time.Duration
	unreferencedTTL time.Duration
	deletedSpaceTTL time.Duration
	gcInitialDelay  time.Duration
	gcInterval      time.Duration
	headConcurrency int
	headTimeout     time.Duration
	logger          *slog.Logger
	now             func() time.Time

	bgMu     sync.Mutex
	stopping bool
	bgWG     sync.WaitGroup
}

func NewService(opts ServiceOptions) *Service {
	quota := opts.Quota.withDefaults()
	putTTL := opts.PresignPutTTL
	if putTTL <= 0 {
		putTTL = DefaultPresignPutTTL
	}
	getTTL := opts.PresignGetTTL
	if getTTL <= 0 {
		getTTL = DefaultPresignGetTTL
	}
	pendingTTL := opts.PendingBlobTTL
	if pendingTTL <= 0 {
		pendingTTL = DefaultPendingBlobTTL
	}
	unrefTTL := opts.UnreferencedTTL
	if unrefTTL <= 0 {
		unrefTTL = DefaultUnreferencedTTL
	}
	delSpaceTTL := opts.DeletedSpaceTTL
	if delSpaceTTL <= 0 {
		delSpaceTTL = DefaultDeletedSpaceTTL
	}
	gcInit := opts.GCInitialDelay
	if gcInit <= 0 {
		gcInit = DefaultGCInitialDelay
	}
	gcInterval := opts.GCInterval
	if gcInterval <= 0 {
		gcInterval = DefaultGCInterval
	}
	headConc := opts.HeadConcurrency
	if headConc <= 0 {
		headConc = DefaultHeadConcurrency
	}
	headTimeout := opts.HeadTimeout
	if headTimeout <= 0 {
		headTimeout = DefaultHeadPerCallTimeout
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}

	return &Service{
		store:           opts.Store,
		blobs:           opts.Blobs,
		quota:           quota,
		presignPutTTL:   putTTL,
		presignGetTTL:   getTTL,
		pendingBlobTTL:  pendingTTL,
		unreferencedTTL: unrefTTL,
		deletedSpaceTTL: delSpaceTTL,
		gcInitialDelay:  gcInit,
		gcInterval:      gcInterval,
		headConcurrency: headConc,
		headTimeout:     headTimeout,
		logger:          logger,
		now:             nowFn,
	}
}

func (s *Service) ListSpaces(ctx context.Context, userID string) (ListSpacesResult, error) {
	return s.store.ListSpaces(ctx, userID, s.quota)
}

func (s *Service) CreateSpace(ctx context.Context, userID, rawName string) (SpaceSummary, error) {
	name, err := ValidateSpaceName(rawName)
	if err != nil {
		return SpaceSummary{}, err
	}
	spaceID, err := crypto.NewUUIDv4()
	if err != nil {
		return SpaceSummary{}, fmt.Errorf("generate space id: %w", err)
	}
	return s.store.CreateSpace(ctx, userID, spaceID, name, s.quota)
}

func (s *Service) GetSpace(ctx context.Context, userID, spaceID string) (GetSpaceResult, error) {
	if !IsValidUUID(spaceID) {
		return GetSpaceResult{}, fmt.Errorf("%w: invalid spaceId", ErrInvalidArgument)
	}
	return s.store.GetSpace(ctx, userID, spaceID, s.quota)
}

func (s *Service) DeleteSpace(ctx context.Context, userID, spaceID string) error {
	if !IsValidUUID(spaceID) {
		return fmt.Errorf("%w: invalid spaceId", ErrInvalidArgument)
	}
	return s.store.SoftDeleteSpace(ctx, userID, spaceID)
}

func (s *Service) GetChanges(ctx context.Context, userID, spaceID string, since int64, limit int, cursor string) (ChangesResult, error) {
	if !IsValidUUID(spaceID) {
		return ChangesResult{}, fmt.Errorf("%w: invalid spaceId", ErrInvalidArgument)
	}
	return s.store.GetChanges(ctx, userID, spaceID, since, limit, cursor)
}

func (s *Service) PresignUpload(ctx context.Context, userID, spaceID string, rawItems []PresignUploadItem) (PresignUploadResult, error) {
	if s.blobs == nil {
		return PresignUploadResult{}, ErrSyncNotConfigured
	}
	if !IsValidUUID(spaceID) {
		return PresignUploadResult{}, fmt.Errorf("%w: invalid spaceId", ErrInvalidArgument)
	}
	if len(rawItems) == 0 || len(rawItems) > MaxPresignBatchSize {
		return PresignUploadResult{}, fmt.Errorf("%w: blobs count must be between 1 and %d", ErrInvalidArgument, MaxPresignBatchSize)
	}

	items := make([]PresignUploadItem, 0, len(rawItems))
	for _, raw := range rawItems {
		sha, ok := NormalizeSHA256(raw.SHA256)
		if !ok {
			return PresignUploadResult{}, fmt.Errorf("%w: invalid sha256 %q", ErrInvalidArgument, raw.SHA256)
		}
		if raw.SizeBytes <= 0 {
			return PresignUploadResult{}, fmt.Errorf("%w: sizeBytes must be positive", ErrInvalidArgument)
		}
		if sha == EmptyFileSHA256 {
			return PresignUploadResult{}, fmt.Errorf("%w: empty file blob does not require upload", ErrInvalidArgument)
		}
		if raw.SizeBytes > s.quota.MaxFileBytes {
			return PresignUploadResult{}, ErrFileTooLarge
		}
		items = append(items, PresignUploadItem{SHA256: sha, SizeBytes: raw.SizeBytes})
	}

	prepared, err := s.store.PreparePresignUploads(ctx, userID, spaceID, items, func(sha string) (string, error) {
		return newBlobStorageKey(spaceID, sha)
	}, s.quota)
	if err != nil {
		return PresignUploadResult{}, err
	}

	results := make([]PresignUploadEntry, 0, len(prepared))
	for _, p := range prepared {
		if p.Status == "exists" {
			results = append(results, PresignUploadEntry{
				SHA256: p.SHA256,
				Status: "exists",
			})
			continue
		}
		signed, err := s.blobs.PresignPut(ctx, p.StorageKey, p.SizeBytes, p.SHA256, s.presignPutTTL)
		if err != nil {
			return PresignUploadResult{}, fmt.Errorf("presign put %s: %w", p.SHA256, err)
		}
		exp := signed.ExpiresAt
		results = append(results, PresignUploadEntry{
			SHA256:    p.SHA256,
			Status:    "upload",
			UploadURL: signed.URL,
			Method:    signed.Method,
			Headers:   signed.Headers,
			ExpiresAt: &exp,
		})
	}
	return PresignUploadResult{Results: results}, nil
}

func (s *Service) PresignDownload(ctx context.Context, userID, spaceID string, rawSHAs []string) (PresignDownloadResult, error) {
	if s.blobs == nil {
		return PresignDownloadResult{}, ErrSyncNotConfigured
	}
	if !IsValidUUID(spaceID) {
		return PresignDownloadResult{}, fmt.Errorf("%w: invalid spaceId", ErrInvalidArgument)
	}
	if len(rawSHAs) == 0 || len(rawSHAs) > MaxPresignBatchSize {
		return PresignDownloadResult{}, fmt.Errorf("%w: sha256s count must be between 1 and %d", ErrInvalidArgument, MaxPresignBatchSize)
	}

	access, err := s.store.GetSpaceAccess(ctx, userID, spaceID)
	if err != nil {
		return PresignDownloadResult{}, err
	}
	if !CanRead(access.Role) {
		return PresignDownloadResult{}, ErrForbidden
	}

	unique := make([]string, 0, len(rawSHAs))
	seen := make(map[string]struct{}, len(rawSHAs))
	for _, raw := range rawSHAs {
		sha, ok := NormalizeSHA256(raw)
		if !ok {
			return PresignDownloadResult{}, fmt.Errorf("%w: invalid sha256 %q", ErrInvalidArgument, raw)
		}
		if sha == EmptyFileSHA256 {
			return PresignDownloadResult{}, fmt.Errorf("%w: empty file blob does not require download", ErrInvalidArgument)
		}
		if _, dup := seen[sha]; dup {
			continue
		}
		seen[sha] = struct{}{}
		unique = append(unique, sha)
	}

	records, err := s.store.GetBlobsBySHA(ctx, spaceID, unique)
	if err != nil {
		return PresignDownloadResult{}, err
	}

	urls := make(map[string]PresignDownloadEntry, len(unique))
	for _, sha := range unique {
		rec, ok := records[sha]
		if !ok || rec.State != BlobStateReady {
			return PresignDownloadResult{}, ErrBlobNotFound
		}
		signedURL, expiresAt, err := s.blobs.PresignGet(ctx, rec.StorageKey, s.presignGetTTL)
		if err != nil {
			return PresignDownloadResult{}, fmt.Errorf("presign get %s: %w", sha, err)
		}
		urls[sha] = PresignDownloadEntry{
			DownloadURL: signedURL,
			SizeBytes:   rec.SizeBytes,
			ExpiresAt:   expiresAt,
		}
	}
	return PresignDownloadResult{URLs: urls}, nil
}

func (s *Service) Commit(ctx context.Context, userID, spaceID string, req CommitRequest) (CommitResult, error) {
	if s.blobs == nil {
		return CommitResult{}, ErrSyncNotConfigured
	}
	if !IsValidUUID(spaceID) {
		return CommitResult{}, fmt.Errorf("%w: invalid spaceId", ErrInvalidArgument)
	}
	if req.BaseRevision < 0 {
		return CommitResult{}, fmt.Errorf("%w: baseRevision must be non-negative", ErrInvalidArgument)
	}
	idemKey := strings.TrimSpace(req.IdempotencyKey)
	if idemKey == "" || len(idemKey) > MaxIdempotencyKeyLength {
		return CommitResult{}, fmt.Errorf("%w: invalid idempotencyKey", ErrInvalidArgument)
	}
	deviceID := strings.TrimSpace(req.DeviceID)
	if deviceID == "" || len(deviceID) > MaxDeviceIDLength {
		return CommitResult{}, fmt.Errorf("%w: invalid deviceId", ErrInvalidArgument)
	}
	if len(req.Ops) == 0 || len(req.Ops) > MaxCommitOps {
		return CommitResult{}, fmt.Errorf("%w: ops count must be between 1 and %d", ErrInvalidArgument, MaxCommitOps)
	}

	var validatedSpaceName *string
	if req.SpaceName != nil {
		name, err := ValidateSpaceName(*req.SpaceName)
		if err != nil {
			return CommitResult{}, err
		}
		validatedSpaceName = &name
	}

	normalizedOps := make([]CommitOp, 0, len(req.Ops))
	seenDeleteExact := make(map[string]struct{}, len(req.Ops))
	seenDeleteLower := make(map[string]string, len(req.Ops))
	seenUpsertLower := make(map[string]string, len(req.Ops))
	upsertLowerPaths := make([]string, 0, len(req.Ops))
	referencedSHAs := make(map[string]int64)

	for _, op := range req.Ops {
		if err := ValidateSyncPath(op.Path); err != nil {
			return CommitResult{}, err
		}
		if op.ExpectedRevision != nil && *op.ExpectedRevision < 0 {
			return CommitResult{}, fmt.Errorf("%w: expectedRevision must be non-negative", ErrInvalidArgument)
		}
		lowerPath := strings.ToLower(op.Path)

		switch op.Op {
		case OpDelete:
			if _, dup := seenDeleteLower[lowerPath]; dup {
				return CommitResult{}, ErrPathCaseConflict
			}
			if upPath, hasUp := seenUpsertLower[lowerPath]; hasUp && upPath == op.Path {
				return CommitResult{}, fmt.Errorf("%w: cannot both delete and upsert the same path %q", ErrInvalidArgument, op.Path)
			}
			seenDeleteExact[op.Path] = struct{}{}
			seenDeleteLower[lowerPath] = op.Path
			if op.SHA256 != nil || op.SizeBytes != 0 {
				return CommitResult{}, fmt.Errorf("%w: delete op must not include sha256 or sizeBytes", ErrInvalidArgument)
			}
			normalizedOps = append(normalizedOps, CommitOp{
				Op:               OpDelete,
				Path:             op.Path,
				ExpectedRevision: op.ExpectedRevision,
			})
		case OpUpsert:
			if _, dup := seenUpsertLower[lowerPath]; dup {
				return CommitResult{}, ErrPathCaseConflict
			}
			if _, hasDelExact := seenDeleteExact[op.Path]; hasDelExact {
				return CommitResult{}, fmt.Errorf("%w: cannot both delete and upsert the same path %q", ErrInvalidArgument, op.Path)
			}
			seenUpsertLower[lowerPath] = op.Path
			if op.SizeBytes < 0 {
				return CommitResult{}, fmt.Errorf("%w: sizeBytes must be non-negative", ErrInvalidArgument)
			}
			if op.SizeBytes > s.quota.MaxFileBytes {
				return CommitResult{}, ErrFileTooLarge
			}
			if op.SHA256 == nil {
				return CommitResult{}, fmt.Errorf("%w: upsert op requires sha256", ErrInvalidArgument)
			}
			sha, ok := NormalizeSHA256(*op.SHA256)
			if !ok {
				return CommitResult{}, fmt.Errorf("%w: invalid sha256 %q", ErrInvalidArgument, *op.SHA256)
			}
			if op.SizeBytes == 0 && sha != EmptyFileSHA256 {
				return CommitResult{}, fmt.Errorf("%w: zero-byte file must use empty sha256", ErrInvalidArgument)
			}
			if op.SizeBytes > 0 && sha == EmptyFileSHA256 {
				return CommitResult{}, fmt.Errorf("%w: non-zero file cannot use empty sha256", ErrInvalidArgument)
			}
			if op.SizeBytes > 0 {
				if prevSize, exists := referencedSHAs[sha]; exists && prevSize != op.SizeBytes {
					return CommitResult{}, ErrBlobSizeMismatch
				}
				referencedSHAs[sha] = op.SizeBytes
			}
			shaCopy := sha
			normalizedOps = append(normalizedOps, CommitOp{
				Op:               OpUpsert,
				Path:             op.Path,
				SHA256:           &shaCopy,
				SizeBytes:        op.SizeBytes,
				ExpectedRevision: op.ExpectedRevision,
			})
			upsertLowerPaths = append(upsertLowerPaths, lowerPath)
		default:
			return CommitResult{}, fmt.Errorf("%w: unsupported op %q", ErrInvalidArgument, op.Op)
		}
	}

	sort.Strings(upsertLowerPaths)
	for i := 0; i < len(upsertLowerPaths); i++ {
		for j := i + 1; j < len(upsertLowerPaths); j++ {
			if !strings.HasPrefix(upsertLowerPaths[j], upsertLowerPaths[i]) {
				break
			}
			if HasPathPrefixCollision(upsertLowerPaths[i], upsertLowerPaths[j]) {
				return CommitResult{}, ErrPathPrefixConflict
			}
		}
	}

	access, err := s.store.GetSpaceAccess(ctx, userID, spaceID)
	if err != nil {
		return CommitResult{}, err
	}
	if !CanWrite(access.Role) {
		return CommitResult{}, ErrForbidden
	}

	requestHash := computeCommitRequestHash(req.BaseRevision, validatedSpaceName, normalizedOps)
	if match, found, err := s.store.FindCommitByIdempotencyKey(ctx, spaceID, userID, idemKey); err != nil {
		return CommitResult{}, err
	} else if found {
		if match.RequestHash != requestHash {
			return CommitResult{}, ErrIdempotencyConflict
		}
		return CommitResult{
			Revision:         match.Revision,
			HeadRevision:     match.HeadRevision,
			StorageBytes:     match.StorageBytes,
			IdempotentReplay: true,
		}, nil
	}

	var verifiedPending map[string]string
	if len(referencedSHAs) > 0 {
		shas := make([]string, 0, len(referencedSHAs))
		for sha := range referencedSHAs {
			shas = append(shas, sha)
		}
		records, err := s.store.GetBlobsBySHA(ctx, spaceID, shas)
		if err != nil {
			return CommitResult{}, err
		}

		pendingToVerify := make([]BlobRecord, 0)
		for sha, declaredSize := range referencedSHAs {
			rec, ok := records[sha]
			if !ok {
				return CommitResult{}, ErrBlobNotUploaded
			}
			if rec.SizeBytes != declaredSize {
				return CommitResult{}, ErrBlobSizeMismatch
			}
			if rec.State == BlobStatePending {
				pendingToVerify = append(pendingToVerify, rec)
			}
		}

		if len(pendingToVerify) > MaxCommitPendingBlobs {
			return CommitResult{}, fmt.Errorf("%w: commit references too many pending blobs (max %d)", ErrInvalidArgument, MaxCommitPendingBlobs)
		}

		if len(pendingToVerify) > 0 {
			verifiedPending, err = s.verifyPendingBlobs(ctx, pendingToVerify)
			if err != nil {
				return CommitResult{}, err
			}
		}
	}

	return s.store.Commit(ctx, CommitStoreInput{
		SpaceID:         spaceID,
		UserID:          userID,
		BaseRevision:    req.BaseRevision,
		IdempotencyKey:  idemKey,
		RequestHash:     requestHash,
		DeviceID:        deviceID,
		SpaceName:       validatedSpaceName,
		Ops:             normalizedOps,
		VerifiedPending: verifiedPending,
		Quota:           s.quota,
	})
}

func (s *Service) verifyPendingBlobs(ctx context.Context, pending []BlobRecord) (map[string]string, error) {
	sem := make(chan struct{}, s.headConcurrency)
	errCh := make(chan error, len(pending))
	var mu sync.Mutex
	verified := make(map[string]string, len(pending))
	var wg sync.WaitGroup

	for _, rec := range pending {
		wg.Add(1)
		go func(blob BlobRecord) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				errCh <- ctx.Err()
				return
			}

			headCtx, cancel := context.WithTimeout(ctx, s.headTimeout)
			actualSize, exists, err := s.blobs.Head(headCtx, blob.StorageKey)
			cancel()
			if err != nil {
				errCh <- fmt.Errorf("head blob %s: %w", blob.SHA256, err)
				return
			}
			if !exists {
				errCh <- ErrBlobNotUploaded
				return
			}
			if actualSize != blob.SizeBytes {
				errCh <- ErrBlobSizeMismatch
				return
			}
			mu.Lock()
			verified[blob.SHA256] = blob.StorageKey
			mu.Unlock()
		}(rec)
	}

	wg.Wait()
	close(errCh)
	for err := range errCh {
		if err != nil {
			return nil, err
		}
	}
	return verified, nil
}

func (s *Service) StartGC(ctx context.Context) {
	if s.blobs == nil {
		return
	}
	s.bgMu.Lock()
	if s.stopping {
		s.bgMu.Unlock()
		return
	}
	s.bgWG.Add(1)
	s.bgMu.Unlock()

	go func() {
		defer s.bgWG.Done()
		initTimer := time.NewTimer(s.gcInitialDelay)
		select {
		case <-ctx.Done():
			initTimer.Stop()
			return
		case <-initTimer.C:
			s.RunGCOnce(ctx)
		}

		ticker := time.NewTicker(s.gcInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.RunGCOnce(ctx)
			}
		}
	}()
}

func (s *Service) RunGCOnce(ctx context.Context) {
	if s.blobs == nil {
		return
	}
	gcCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	now := s.now().UTC()
	enqueued, err := s.store.SweepExpiredForGC(
		gcCtx,
		now.Add(-s.pendingBlobTTL),
		now.Add(-s.unreferencedTTL),
		now.Add(-s.deletedSpaceTTL),
		DefaultGCBatchSize,
	)
	if err != nil {
		s.logger.Warn("sync gc sweep failed", "err", err)
	} else if enqueued > 0 {
		s.logger.Info("sync gc swept expired objects", "count", enqueued)
	}

	items, err := s.store.ListGCQueue(gcCtx, DefaultGCBatchSize)
	if err != nil {
		s.logger.Warn("sync gc list queue failed", "err", err)
		return
	}
	deletedCount := 0
	for _, item := range items {
		delCtx, delCancel := context.WithTimeout(gcCtx, s.headTimeout)
		delErr := s.blobs.Delete(delCtx, item.StorageKey)
		delCancel()
		if delErr != nil {
			s.logger.Warn("sync gc blob delete failed", "queue_id", item.ID, "err", delErr)
			continue
		}
		if err := s.store.DeleteGCQueueItem(gcCtx, item.ID); err != nil {
			s.logger.Warn("sync gc queue ack failed", "queue_id", item.ID, "err", err)
			continue
		}
		deletedCount++
	}
	if deletedCount > 0 {
		s.logger.Info("sync gc deleted blobs from object store", "count", deletedCount)
	}
}

func (s *Service) WaitBackground() {
	s.bgMu.Lock()
	s.stopping = true
	s.bgMu.Unlock()
	s.bgWG.Wait()
}

func newBlobStorageKey(spaceID, sha256Hex string) (string, error) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return "", err
	}
	return fmt.Sprintf("spaces/%s/blobs/%s/%s/%s", spaceID, sha256Hex[:2], sha256Hex, hex.EncodeToString(nonce[:])), nil
}

func computeCommitRequestHash(baseRev int64, spaceName *string, ops []CommitOp) string {
	sorted := make([]CommitOp, len(ops))
	copy(sorted, ops)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].Path != sorted[j].Path {
			return sorted[i].Path < sorted[j].Path
		}
		return sorted[i].Op < sorted[j].Op
	})
	payload := struct {
		BaseRevision int64      `json:"baseRevision"`
		SpaceName    *string    `json:"spaceName,omitempty"`
		Ops          []CommitOp `json:"ops"`
	}{
		BaseRevision: baseRev,
		SpaceName:    spaceName,
		Ops:          sorted,
	}
	raw, _ := json.Marshal(payload)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

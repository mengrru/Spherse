package sync

import (
	"errors"
	"time"
)

const (
	EmptyFileSHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

	RoleOwner  = "owner"
	RoleEditor = "editor"
	RoleViewer = "viewer"

	BlobStatePending = "pending"
	BlobStateReady   = "ready"

	OpUpsert = "upsert"
	OpDelete = "delete"

	DefaultMaxFileBytes           = int64(20 << 20)
	DefaultMaxSpaceBytes          = int64(500 << 20)
	DefaultMaxUserBytes           = int64(1 << 30)
	DefaultMaxSpacesPerUser       = 20
	DefaultMaxPendingBytesPerSpc  = int64(200 << 20)
	DefaultMaxPendingBlobsPerSpc  = 500
	DefaultMaxActiveFilesPerSpace = 10000

	MaxPresignBatchSize       = 50
	MaxCommitOps              = 200
	MaxCommitPendingBlobs     = 50
	MaxChangesLimit           = 500
	DefaultChangesLimit       = 200
	MaxSpaceNameCodePoints    = 64
	MaxDeviceIDLength         = 128
	MaxIdempotencyKeyLength   = 128
	DefaultPresignPutTTL      = 10 * time.Minute
	DefaultPresignGetTTL      = 10 * time.Minute
	DefaultPendingBlobTTL     = 2 * time.Hour
	DefaultUnreferencedTTL    = 7 * 24 * time.Hour
	DefaultDeletedSpaceTTL    = 7 * 24 * time.Hour
	DefaultGCInitialDelay     = 30 * time.Second
	DefaultGCInterval         = 5 * time.Minute
	DefaultGCBatchSize        = 100
	DefaultHeadConcurrency    = 16
	DefaultHeadPerCallTimeout = 3 * time.Second
)

var (
	ErrSyncNotConfigured     = errors.New("cloud sync is not configured")
	ErrSpaceNotFound         = errors.New("space not found")
	ErrForbidden             = errors.New("forbidden")
	ErrInvalidArgument       = errors.New("invalid argument")
	ErrInvalidPath           = errors.New("invalid sync path")
	ErrSpaceLimitExceeded    = errors.New("space limit exceeded")
	ErrFileTooLarge          = errors.New("file too large")
	ErrQuotaExceeded         = errors.New("storage quota exceeded")
	ErrPendingQuotaExceeded  = errors.New("pending upload quota exceeded")
	ErrActiveFileLimit       = errors.New("active file limit exceeded")
	ErrBlobNotFound          = errors.New("blob not found")
	ErrBlobNotUploaded       = errors.New("blob not uploaded")
	ErrBlobSizeMismatch      = errors.New("blob size mismatch")
	ErrIdempotencyConflict   = errors.New("idempotency key conflict")
	ErrPathCaseConflict      = errors.New("path case conflict")
	ErrPathPrefixConflict    = errors.New("path file/directory prefix conflict")
)

type RevisionConflictError struct {
	HeadRevision int64
	Conflicts    []string
}

func (e *RevisionConflictError) Error() string {
	return "space revision conflict"
}

type QuotaConfig struct {
	MaxFileBytes           int64
	MaxSpaceBytes          int64
	MaxUserBytes           int64
	MaxSpacesPerUser       int
	MaxPendingBytesPerSpc  int64
	MaxPendingBlobsPerSpc  int
	MaxActiveFilesPerSpace int
}

func (q QuotaConfig) withDefaults() QuotaConfig {
	if q.MaxFileBytes <= 0 {
		q.MaxFileBytes = DefaultMaxFileBytes
	}
	if q.MaxSpaceBytes <= 0 {
		q.MaxSpaceBytes = DefaultMaxSpaceBytes
	}
	if q.MaxUserBytes <= 0 {
		q.MaxUserBytes = DefaultMaxUserBytes
	}
	if q.MaxSpacesPerUser <= 0 {
		q.MaxSpacesPerUser = DefaultMaxSpacesPerUser
	}
	if q.MaxPendingBytesPerSpc <= 0 {
		q.MaxPendingBytesPerSpc = DefaultMaxPendingBytesPerSpc
	}
	if q.MaxPendingBlobsPerSpc <= 0 {
		q.MaxPendingBlobsPerSpc = DefaultMaxPendingBlobsPerSpc
	}
	if q.MaxActiveFilesPerSpace <= 0 {
		q.MaxActiveFilesPerSpace = DefaultMaxActiveFilesPerSpace
	}
	return q
}

type SpaceSummary struct {
	ID              string    `json:"id"`
	Name            string    `json:"name"`
	Role            string    `json:"role"`
	HeadRevision    int64     `json:"headRevision"`
	StorageBytes    int64     `json:"storageBytes"`
	ActiveFileCount int       `json:"activeFileCount"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

type SyncQuota struct {
	UsedBytes        int64 `json:"usedBytes"`
	MaxUserBytes     int64 `json:"maxUserBytes"`
	MaxSpaceBytes    int64 `json:"maxSpaceBytes"`
	MaxFileBytes     int64 `json:"maxFileBytes"`
	SpaceCount       int   `json:"spaceCount"`
	MaxSpacesPerUser int   `json:"maxSpacesPerUser"`
}

type ListSpacesResult struct {
	Spaces []SpaceSummary `json:"spaces"`
	Quota  SyncQuota      `json:"quota"`
}

type GetSpaceResult struct {
	Space SpaceSummary `json:"space"`
	Quota SyncQuota    `json:"quota"`
}

type FileEntry struct {
	Path      string    `json:"path"`
	Deleted   bool      `json:"deleted"`
	SHA256    *string   `json:"sha256,omitempty"`
	SizeBytes int64     `json:"sizeBytes"`
	Revision  int64     `json:"revision"`
	UpdatedBy string    `json:"updatedBy"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type ChangesResult struct {
	HeadRevision  int64       `json:"headRevision"`
	Role          string      `json:"role"`
	ResetRequired bool        `json:"resetRequired"`
	Entries       []FileEntry `json:"entries"`
	HasMore       bool        `json:"hasMore"`
	NextCursor    *string     `json:"nextCursor,omitempty"`
}

type PresignUploadItem struct {
	SHA256    string `json:"sha256"`
	SizeBytes int64  `json:"sizeBytes"`
}

type PresignUploadEntry struct {
	SHA256    string            `json:"sha256"`
	Status    string            `json:"status"`
	UploadURL string            `json:"uploadUrl,omitempty"`
	Method    string            `json:"method,omitempty"`
	Headers   map[string]string `json:"headers,omitempty"`
	ExpiresAt *time.Time        `json:"expiresAt,omitempty"`
}

type PresignUploadResult struct {
	Results []PresignUploadEntry `json:"results"`
}

type PresignDownloadEntry struct {
	DownloadURL string    `json:"downloadUrl"`
	SizeBytes   int64     `json:"sizeBytes"`
	ExpiresAt   time.Time `json:"expiresAt"`
}

type PresignDownloadResult struct {
	URLs map[string]PresignDownloadEntry `json:"urls"`
}

type CommitOp struct {
	Op               string  `json:"op"`
	Path             string  `json:"path"`
	SHA256           *string `json:"sha256,omitempty"`
	SizeBytes        int64   `json:"sizeBytes,omitempty"`
	ExpectedRevision *int64  `json:"expectedRevision,omitempty"`
}

type CommitRequest struct {
	BaseRevision   int64      `json:"baseRevision"`
	IdempotencyKey string     `json:"idempotencyKey"`
	DeviceID       string     `json:"deviceId"`
	SpaceName      *string    `json:"spaceName,omitempty"`
	Ops            []CommitOp `json:"ops"`
}

type CommitResult struct {
	Revision         int64 `json:"revision"`
	HeadRevision     int64 `json:"headRevision"`
	StorageBytes     int64 `json:"storageBytes"`
	IdempotentReplay bool  `json:"idempotentReplay"`
}

type BlobRecord struct {
	SpaceID        string
	SHA256         string
	SizeBytes      int64
	StorageKey     string
	State          string
	CreatedAt      time.Time
	UnreferencedAt *time.Time
}

type GCQueueItem struct {
	ID         int64
	StorageKey string
}

type SpaceAccess struct {
	SpaceID        string
	BillingOwnerID string
	Role           string
}

func CanRead(role string) bool {
	return role == RoleOwner || role == RoleEditor || role == RoleViewer
}

func CanWrite(role string) bool {
	return role == RoleOwner || role == RoleEditor
}

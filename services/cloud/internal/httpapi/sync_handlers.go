package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/mengrru/Spherse/services/cloud/internal/reqlog"
	cloudsync "github.com/mengrru/Spherse/services/cloud/internal/sync"
)

const (
	syncCommitMaxBodyBytes = 2 << 20
	syncCommitWriteTimeout = 60 * time.Second
)

type SyncService interface {
	ListSpaces(ctx context.Context, userID string) (cloudsync.ListSpacesResult, error)
	CreateSpace(ctx context.Context, userID, name string) (cloudsync.SpaceSummary, error)
	GetSpace(ctx context.Context, userID, spaceID string) (cloudsync.GetSpaceResult, error)
	DeleteSpace(ctx context.Context, userID, spaceID string) error
	GetChanges(ctx context.Context, userID, spaceID string, since int64, limit int, cursor string) (cloudsync.ChangesResult, error)
	PresignUpload(ctx context.Context, userID, spaceID string, items []cloudsync.PresignUploadItem) (cloudsync.PresignUploadResult, error)
	PresignDownload(ctx context.Context, userID, spaceID string, sha256s []string) (cloudsync.PresignDownloadResult, error)
	Commit(ctx context.Context, userID, spaceID string, req cloudsync.CommitRequest) (cloudsync.CommitResult, error)
}

type SyncHandlers struct {
	svc    SyncService
	logger *slog.Logger
}

func NewSyncHandlers(svc SyncService, logger *slog.Logger) *SyncHandlers {
	if logger == nil {
		logger = slog.Default()
	}
	return &SyncHandlers{
		svc:    svc,
		logger: logger,
	}
}

func (h *SyncHandlers) HandleListSpaces(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.svc == nil {
		writeError(w, http.StatusServiceUnavailable, "sync_not_configured", "Cloud sync is not configured")
		return
	}
	identity, ok := IdentityFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
		return
	}
	res, err := h.svc.ListSpaces(r.Context(), identity.User.ID)
	if err != nil {
		h.writeSyncError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

type createSpaceRequestBody struct {
	Name string `json:"name"`
}

type createSpaceResponseBody struct {
	Space cloudsync.SpaceSummary `json:"space"`
}

func (h *SyncHandlers) HandleCreateSpace(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.svc == nil {
		writeError(w, http.StatusServiceUnavailable, "sync_not_configured", "Cloud sync is not configured")
		return
	}
	identity, ok := IdentityFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
		return
	}
	var body createSpaceRequestBody
	if !decodeStrictJSON(w, r, &body) {
		return
	}
	sp, err := h.svc.CreateSpace(r.Context(), identity.User.ID, body.Name)
	if err != nil {
		h.writeSyncError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, createSpaceResponseBody{Space: sp})
}

func (h *SyncHandlers) HandleGetSpace(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.svc == nil {
		writeError(w, http.StatusServiceUnavailable, "sync_not_configured", "Cloud sync is not configured")
		return
	}
	identity, ok := IdentityFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
		return
	}
	spaceID := r.PathValue("spaceId")
	res, err := h.svc.GetSpace(r.Context(), identity.User.ID, spaceID)
	if err != nil {
		h.writeSyncError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *SyncHandlers) HandleDeleteSpace(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.svc == nil {
		writeError(w, http.StatusServiceUnavailable, "sync_not_configured", "Cloud sync is not configured")
		return
	}
	identity, ok := IdentityFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
		return
	}
	spaceID := r.PathValue("spaceId")
	if err := h.svc.DeleteSpace(r.Context(), identity.User.ID, spaceID); err != nil {
		h.writeSyncError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *SyncHandlers) HandleGetChanges(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.svc == nil {
		writeError(w, http.StatusServiceUnavailable, "sync_not_configured", "Cloud sync is not configured")
		return
	}
	identity, ok := IdentityFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
		return
	}
	spaceID := r.PathValue("spaceId")
	q := r.URL.Query()

	var since int64
	if rawSince := strings.TrimSpace(q.Get("since")); rawSince != "" {
		parsed, err := strconv.ParseInt(rawSince, 10, 64)
		if err != nil || parsed < 0 {
			writeError(w, http.StatusBadRequest, "invalid_request", "Invalid since query parameter")
			return
		}
		since = parsed
	}

	limit := cloudsync.DefaultChangesLimit
	if rawLimit := strings.TrimSpace(q.Get("limit")); rawLimit != "" {
		parsed, err := strconv.Atoi(rawLimit)
		if err != nil || parsed <= 0 || parsed > cloudsync.MaxChangesLimit {
			writeError(w, http.StatusBadRequest, "invalid_request", "Invalid limit query parameter")
			return
		}
		limit = parsed
	}

	cursor := strings.TrimSpace(q.Get("cursor"))
	res, err := h.svc.GetChanges(r.Context(), identity.User.ID, spaceID, since, limit, cursor)
	if err != nil {
		h.writeSyncError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

type presignUploadRequestBody struct {
	Blobs []cloudsync.PresignUploadItem `json:"blobs"`
}

func (h *SyncHandlers) HandlePresignUpload(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.svc == nil {
		writeError(w, http.StatusServiceUnavailable, "sync_not_configured", "Cloud sync is not configured")
		return
	}
	identity, ok := IdentityFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
		return
	}
	spaceID := r.PathValue("spaceId")
	var body presignUploadRequestBody
	if !decodeStrictJSON(w, r, &body) {
		return
	}
	res, err := h.svc.PresignUpload(r.Context(), identity.User.ID, spaceID, body.Blobs)
	if err != nil {
		h.writeSyncError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

type presignDownloadRequestBody struct {
	SHA256s []string `json:"sha256s"`
}

func (h *SyncHandlers) HandlePresignDownload(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.svc == nil {
		writeError(w, http.StatusServiceUnavailable, "sync_not_configured", "Cloud sync is not configured")
		return
	}
	identity, ok := IdentityFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
		return
	}
	spaceID := r.PathValue("spaceId")
	var body presignDownloadRequestBody
	if !decodeStrictJSON(w, r, &body) {
		return
	}
	res, err := h.svc.PresignDownload(r.Context(), identity.User.ID, spaceID, body.SHA256s)
	if err != nil {
		h.writeSyncError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *SyncHandlers) HandleCommit(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.svc == nil {
		writeError(w, http.StatusServiceUnavailable, "sync_not_configured", "Cloud sync is not configured")
		return
	}
	identity, ok := IdentityFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
		return
	}
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Now().Add(syncCommitWriteTimeout))

	spaceID := r.PathValue("spaceId")
	var body cloudsync.CommitRequest
	if !decodeStrictJSON(w, r, &body) {
		return
	}
	res, err := h.svc.Commit(r.Context(), identity.User.ID, spaceID, body)
	if err != nil {
		h.writeSyncError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

type revisionConflictResponseBody struct {
	Error        apiErrorDetail `json:"error"`
	HeadRevision int64          `json:"headRevision"`
	Conflicts    []string       `json:"conflicts,omitempty"`
}

func (h *SyncHandlers) writeSyncError(w http.ResponseWriter, r *http.Request, err error) {
	var revErr *cloudsync.RevisionConflictError
	if errors.As(err, &revErr) {
		writeJSON(w, http.StatusConflict, revisionConflictResponseBody{
			Error: apiErrorDetail{
				Code:    "revision_conflict",
				Message: "Space revision has advanced; pull changes before committing",
			},
			HeadRevision: revErr.HeadRevision,
			Conflicts:    revErr.Conflicts,
		})
		return
	}

	switch {
	case errors.Is(err, context.Canceled):
		return
	case errors.Is(err, cloudsync.ErrSyncNotConfigured):
		writeError(w, http.StatusServiceUnavailable, "sync_not_configured", "Cloud sync is not configured")
	case errors.Is(err, cloudsync.ErrSpaceNotFound):
		writeError(w, http.StatusNotFound, "space_not_found", "Space not found")
	case errors.Is(err, cloudsync.ErrBlobNotFound):
		writeError(w, http.StatusNotFound, "blob_not_found", "Blob not found")
	case errors.Is(err, cloudsync.ErrForbidden):
		writeError(w, http.StatusForbidden, "forbidden", "Insufficient permissions for this space")
	case errors.Is(err, cloudsync.ErrSpaceLimitExceeded):
		writeError(w, http.StatusForbidden, "space_limit_exceeded", "Maximum number of cloud spaces reached")
	case errors.Is(err, cloudsync.ErrInvalidPath):
		writeError(w, http.StatusBadRequest, "invalid_path", err.Error())
	case errors.Is(err, cloudsync.ErrInvalidArgument):
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
	case errors.Is(err, cloudsync.ErrFileTooLarge):
		writeError(w, http.StatusRequestEntityTooLarge, "file_too_large", "File exceeds maximum allowed sync size")
	case errors.Is(err, cloudsync.ErrQuotaExceeded):
		writeError(w, http.StatusPaymentRequired, "quota_exceeded", "Cloud storage quota exceeded")
	case errors.Is(err, cloudsync.ErrPendingQuotaExceeded):
		writeError(w, http.StatusTooManyRequests, "pending_quota_exceeded", "Too many pending uploads for this space")
	case errors.Is(err, cloudsync.ErrActiveFileLimit):
		writeError(w, http.StatusForbidden, "active_file_limit_exceeded", "Maximum active files per space reached")
	case errors.Is(err, cloudsync.ErrBlobNotUploaded):
		writeError(w, http.StatusConflict, "blob_not_uploaded", "Referenced blob has not been uploaded")
	case errors.Is(err, cloudsync.ErrBlobSizeMismatch):
		writeError(w, http.StatusConflict, "blob_size_mismatch", "Declared blob size does not match uploaded content")
	case errors.Is(err, cloudsync.ErrIdempotencyConflict):
		writeError(w, http.StatusConflict, "idempotency_key_conflict", "Idempotency key reused with a different request payload")
	case errors.Is(err, cloudsync.ErrPathCaseConflict):
		writeError(w, http.StatusConflict, "path_case_conflict", "Path conflicts with an existing file differing only in letter case")
	case errors.Is(err, cloudsync.ErrPathPrefixConflict):
		writeError(w, http.StatusConflict, "path_prefix_conflict", "Path conflicts with an existing file or directory prefix")
	default:
		reqlog.Logger(r.Context(), h.logger).Error("sync request failed", "path", r.URL.Path, "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Internal server error")
	}
}

func decodeStrictJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "payload_too_large", "Request body exceeds size limit")
			return false
		}
		writeError(w, http.StatusBadRequest, "invalid_request", "Invalid JSON request body")
		return false
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "payload_too_large", "Request body exceeds size limit")
			return false
		}
		writeError(w, http.StatusBadRequest, "invalid_request", "Request body must contain a single JSON object")
		return false
	}
	return true
}

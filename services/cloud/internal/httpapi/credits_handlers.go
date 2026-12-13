package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/mengrru/Spherse/services/cloud/internal/credits"
	"github.com/mengrru/Spherse/services/cloud/internal/reqlog"
)

type CreditsBalanceReader interface {
	GetBalance(ctx context.Context, userID string) (credits.Balance, error)
}

type CreditsHandlers struct {
	credits CreditsBalanceReader
	logger  *slog.Logger
}

func NewCreditsHandlers(credits CreditsBalanceReader, logger *slog.Logger) *CreditsHandlers {
	if logger == nil {
		logger = slog.Default()
	}
	return &CreditsHandlers{
		credits: credits,
		logger:  logger,
	}
}

func (h *CreditsHandlers) HandleGetBalance(w http.ResponseWriter, r *http.Request) {
	if h.credits == nil {
		writeError(w, http.StatusServiceUnavailable, "credits_unavailable", "Credits service is not configured")
		return
	}
	id, ok := IdentityFromContext(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Authentication required")
		return
	}
	bal, err := h.credits.GetBalance(r.Context(), id.User.ID)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return
		}
		reqlog.Logger(r.Context(), h.logger).Error("get credits balance failed", "user_id", id.User.ID, "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Failed to load credits balance")
		return
	}
	writeJSON(w, http.StatusOK, bal)
}

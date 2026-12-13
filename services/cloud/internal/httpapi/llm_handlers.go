package httpapi

import (
	"net/http"

	"github.com/mengrru/Spherse/services/cloud/internal/llm"
)

type LLMProxyHandler interface {
	ServeChatCompletions(w http.ResponseWriter, r *http.Request, userID string, sidHash []byte)
}

type LLMHandlers struct {
	proxy LLMProxyHandler
}

func NewLLMHandlers(proxy LLMProxyHandler) *LLMHandlers {
	return &LLMHandlers{proxy: proxy}
}

func (h *LLMHandlers) HandleChatCompletions(w http.ResponseWriter, r *http.Request) {
	if h.proxy == nil {
		writeAuthError(w, http.StatusServiceUnavailable, "llm_proxy_disabled", "service_unavailable", "LLM proxy is not configured")
		return
	}
	id, ok := LLMIdentityFromContext(r.Context())
	if !ok {
		writeAuthError(w, http.StatusUnauthorized, "unauthorized", "authentication_error", "Authentication required")
		return
	}
	h.proxy.ServeChatCompletions(w, r, id.UserID, id.SessionIDHash)
}

func DefaultLLMMaxBodyBytes() int64 {
	return llm.MaxRequestBodyBytes
}

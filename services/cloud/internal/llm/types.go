package llm

import (
	"context"
	"net/http"

	"github.com/mengrru/Spherse/services/cloud/internal/credits"
)

type ModelSpec struct {
	PublicID      string
	Provider      string
	UpstreamModel string
	Pricing       credits.Pricing
	MaxTokensCap  int
	Enabled       bool
}

type NormalizedChatRequest struct {
	ModelID            string
	Stream             bool
	RequestedMaxTokens int
	EstimatedInputToks int
	Fields             map[string]any
}

type ProviderAdapter interface {
	Name() string
	NormalizeRequest(rawBody []byte, spec ModelSpec) (*NormalizedChatRequest, error)
	BuildHTTPRequest(ctx context.Context, spec ModelSpec, req *NormalizedChatRequest, upstreamMaxTokens int) (*http.Request, error)
}

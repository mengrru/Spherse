package llm

import (
	"strings"

	"github.com/mengrru/Spherse/services/cloud/internal/config"
	"github.com/mengrru/Spherse/services/cloud/internal/credits"
)

const (
	ProviderDeepSeek        = "deepseek"
	DefaultModelID          = "deepseek-flash"
	DefaultDeepSeekMaxToks  = 384000
)

type Registry struct {
	models   map[string]ModelSpec
	adapters map[string]ProviderAdapter
}

func NewRegistry(overrides map[string]config.ModelPricingOverride, adapters ...ProviderAdapter) *Registry {
	models := map[string]ModelSpec{
		DefaultModelID: {
			PublicID:      DefaultModelID,
			Provider:      ProviderDeepSeek,
			UpstreamModel: DefaultModelID,
			Pricing:       credits.DefaultDeepSeekFlashPricing,
			MaxTokensCap:  DefaultDeepSeekMaxToks,
			Enabled:       true,
		},
	}

	for id, ov := range overrides {
		key := strings.TrimSpace(id)
		if key == "" {
			continue
		}
		spec, exists := models[key]
		if !exists {
			spec = ModelSpec{
				PublicID:      key,
				Provider:      ProviderDeepSeek,
				UpstreamModel: key,
				Enabled:       true,
			}
		}
		if p := strings.TrimSpace(ov.Provider); p != "" {
			spec.Provider = p
		}
		if u := strings.TrimSpace(ov.UpstreamModel); u != "" {
			spec.UpstreamModel = u
		}
		if ov.InputMissMicroPer1M > 0 || !exists {
			spec.Pricing.InputMissMicroPer1M = ov.InputMissMicroPer1M
		}
		if ov.InputHitMicroPer1M > 0 || !exists {
			spec.Pricing.InputHitMicroPer1M = ov.InputHitMicroPer1M
		}
		if ov.OutputMicroPer1M > 0 || !exists {
			spec.Pricing.OutputMicroPer1M = ov.OutputMicroPer1M
		}
		if ov.MaxTokensCap > 0 {
			spec.MaxTokensCap = ov.MaxTokensCap
		}
		if ov.Enabled != nil {
			spec.Enabled = *ov.Enabled
		}
		models[key] = spec
	}

	adapterMap := make(map[string]ProviderAdapter, len(adapters))
	for _, a := range adapters {
		if a != nil {
			adapterMap[a.Name()] = a
		}
	}

	return &Registry{
		models:   models,
		adapters: adapterMap,
	}
}

func (r *Registry) Resolve(modelID string) (ModelSpec, ProviderAdapter, bool, bool) {
	if r == nil {
		return ModelSpec{}, nil, false, false
	}
	spec, ok := r.models[strings.TrimSpace(modelID)]
	if !ok || !spec.Enabled {
		return ModelSpec{}, nil, false, false
	}
	adapter, ok := r.adapters[spec.Provider]
	if !ok {
		return spec, nil, true, false
	}
	return spec, adapter, true, true
}

package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
)

const (
	minEstimatedInputTokens = 100
	tokensPerImageEstimate  = 2000
	bytesPerTokenEstimate   = 3
)

var allowedRequestFields = map[string]struct{}{
	"messages":          {},
	"tools":             {},
	"tool_choice":       {},
	"response_format":   {},
	"temperature":       {},
	"top_p":             {},
	"stop":              {},
	"presence_penalty":  {},
	"frequency_penalty": {},
	"thinking":          {},
	"reasoning_effort":  {},
	"stream":            {},
}

type DeepSeekAdapter struct {
	baseURL string
	apiKey  string
}

func NewDeepSeekAdapter(baseURL, apiKey string) *DeepSeekAdapter {
	return &DeepSeekAdapter{
		baseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		apiKey:  strings.TrimSpace(apiKey),
	}
}

func (a *DeepSeekAdapter) Name() string {
	return ProviderDeepSeek
}

func (a *DeepSeekAdapter) NormalizeRequest(rawBody []byte, spec ModelSpec) (*NormalizedChatRequest, error) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(rawBody, &raw); err != nil {
		return nil, errors.New("request body must be valid JSON object")
	}

	rawMessages, ok := raw["messages"]
	if !ok {
		return nil, errors.New("messages field is required")
	}
	var messages []any
	if err := json.Unmarshal(rawMessages, &messages); err != nil || len(messages) == 0 {
		return nil, errors.New("messages must be a non-empty array")
	}

	if rawN, exists := raw["n"]; exists {
		var nVal int
		if err := json.Unmarshal(rawN, &nVal); err != nil || nVal != 1 {
			return nil, errors.New("n must be 1")
		}
	}

	stream := false
	if rawStream, exists := raw["stream"]; exists {
		if err := json.Unmarshal(rawStream, &stream); err != nil {
			return nil, errors.New("stream must be a boolean")
		}
	}

	requestedMaxTokens := 0
	if rawMax, exists := raw["max_tokens"]; exists && string(rawMax) != "null" {
		var v int
		if err := json.Unmarshal(rawMax, &v); err != nil || v <= 0 {
			return nil, errors.New("max_tokens must be a positive integer")
		}
		requestedMaxTokens = v
	}
	if rawMaxComp, exists := raw["max_completion_tokens"]; exists && string(rawMaxComp) != "null" {
		var v int
		if err := json.Unmarshal(rawMaxComp, &v); err != nil || v <= 0 {
			return nil, errors.New("max_completion_tokens must be a positive integer")
		}
		if requestedMaxTokens == 0 || v < requestedMaxTokens {
			requestedMaxTokens = v
		}
	}

	fields := make(map[string]any, len(allowedRequestFields))
	for k, v := range raw {
		if _, allowed := allowedRequestFields[k]; !allowed {
			continue
		}
		var decoded any
		if err := json.Unmarshal(v, &decoded); err != nil {
			return nil, fmt.Errorf("invalid field %q", k)
		}
		fields[k] = decoded
	}

	estTokens := estimateInputTokens(fields)
	return &NormalizedChatRequest{
		ModelID:            spec.PublicID,
		Stream:             stream,
		RequestedMaxTokens: requestedMaxTokens,
		EstimatedInputToks: estTokens,
		Fields:             fields,
	}, nil
}

func (a *DeepSeekAdapter) BuildHTTPRequest(ctx context.Context, spec ModelSpec, req *NormalizedChatRequest, upstreamMaxTokens int) (*http.Request, error) {
	if a.apiKey == "" {
		return nil, errors.New("deepseek api key not configured")
	}
	payload := make(map[string]any, len(req.Fields)+4)
	for k, v := range req.Fields {
		payload[k] = v
	}
	payload["model"] = spec.UpstreamModel
	payload["n"] = 1
	payload["max_tokens"] = upstreamMaxTokens
	if req.Stream {
		payload["stream"] = true
		payload["stream_options"] = map[string]any{"include_usage": true}
	} else {
		payload["stream"] = false
		delete(payload, "stream_options")
	}

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal upstream payload: %w", err)
	}

	endpoint := a.baseURL + "/chat/completions"
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, fmt.Errorf("build upstream request: %w", err)
	}
	httpReq.Header.Set("Authorization", "Bearer "+a.apiKey)
	httpReq.Header.Set("Content-Type", "application/json")
	if req.Stream {
		httpReq.Header.Set("Accept", "text/event-stream")
	} else {
		httpReq.Header.Set("Accept", "application/json")
	}
	return httpReq, nil
}

func estimateInputTokens(fields map[string]any) int {
	var textBytes int
	var imageCount int

	if msgs, ok := fields["messages"].([]any); ok {
		for _, m := range msgs {
			countMessageValue(m, &textBytes, &imageCount)
		}
	}
	for _, extraKey := range []string{"tools", "tool_choice", "response_format"} {
		if val, ok := fields[extraKey]; ok && val != nil {
			if b, err := json.Marshal(val); err == nil {
				textBytes += len(b)
			}
		}
	}

	est := textBytes/bytesPerTokenEstimate + imageCount*tokensPerImageEstimate
	if est < minEstimatedInputTokens {
		return minEstimatedInputTokens
	}
	return est
}

func countMessageValue(v any, textBytes *int, imageCount *int) {
	switch val := v.(type) {
	case string:
		*textBytes += len(val)
	case []any:
		for _, item := range val {
			countMessageValue(item, textBytes, imageCount)
		}
	case map[string]any:
		typ, _ := val["type"].(string)
		isInputImage := typ == "input_image"
		if isInputImage {
			*imageCount++
		}
		for k, sub := range val {
			if k == "image_url" {
				if sub != nil && !isInputImage {
					*imageCount++
				}
				continue
			}
			if isInputImage && (k == "url" || k == "data") {
				continue
			}
			*textBytes += len(k)
			countMessageValue(sub, textBytes, imageCount)
		}
	}
}

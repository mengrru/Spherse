package reqlog

import (
	"context"
	"log/slog"
	"strings"
)

type ctxKey string

const (
	ctxKeyRequestID ctxKey = "request_id"
	ctxKeyCFRay     ctxKey = "cf_ray"
	maxCFRayLength         = 64
)

func WithRequestID(ctx context.Context, reqID string) context.Context {
	return context.WithValue(ctx, ctxKeyRequestID, reqID)
}

func RequestID(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	v, _ := ctx.Value(ctxKeyRequestID).(string)
	return v
}

func WithCFRay(ctx context.Context, raw string) context.Context {
	sanitized := SanitizeCFRay(raw)
	if sanitized == "" {
		return ctx
	}
	return context.WithValue(ctx, ctxKeyCFRay, sanitized)
}

func CFRay(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	v, _ := ctx.Value(ctxKeyCFRay).(string)
	return v
}

func SanitizeCFRay(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > maxCFRayLength {
		return ""
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
		if !isAlphaNum && c != '-' {
			return ""
		}
	}
	return s
}

func Logger(ctx context.Context, base *slog.Logger) *slog.Logger {
	if base == nil {
		base = slog.Default()
	}
	reqID := RequestID(ctx)
	cfRay := CFRay(ctx)
	switch {
	case reqID != "" && cfRay != "":
		return base.With("request_id", reqID, "cf_ray", cfRay)
	case reqID != "":
		return base.With("request_id", reqID)
	case cfRay != "":
		return base.With("cf_ray", cfRay)
	default:
		return base
	}
}

package reqlog

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
)

func TestSanitizeCFRay(t *testing.T) {
	if got := SanitizeCFRay(" 8f9a1b2c3d4e5f60-SIN "); got != "8f9a1b2c3d4e5f60-SIN" {
		t.Fatalf("unexpected sanitized cf-ray: %q", got)
	}
	bad := []string{
		"",
		"   ",
		"abc\ninjected",
		"abc/def",
		"abc def",
		strings.Repeat("a", maxCFRayLength+1),
	}
	for _, raw := range bad {
		if got := SanitizeCFRay(raw); got != "" {
			t.Errorf("expected %q to be rejected, got %q", raw, got)
		}
	}
}

func TestLoggerAttachesRequestIDAndCFRay(t *testing.T) {
	var buf bytes.Buffer
	base := slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))

	ctx := WithRequestID(context.Background(), "req-123")
	ctx = WithCFRay(ctx, "8f9a1b2c3d4e5f60-SIN")
	Logger(ctx, base).Info("hello")

	var line map[string]any
	if err := json.Unmarshal(buf.Bytes(), &line); err != nil {
		t.Fatalf("unmarshal log json: %v", err)
	}
	if line["request_id"] != "req-123" {
		t.Fatalf("expected request_id=req-123, got %v", line["request_id"])
	}
	if line["cf_ray"] != "8f9a1b2c3d4e5f60-SIN" {
		t.Fatalf("expected cf_ray=8f9a1b2c3d4e5f60-SIN, got %v", line["cf_ray"])
	}
}

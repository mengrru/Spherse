package sync

import (
	"encoding/hex"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

const MaxSyncPathBytes = 512

var (
	uuidRe           = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	windowsReserved  = map[string]struct{}{
		"con": {}, "prn": {}, "aux": {}, "nul": {},
		"com1": {}, "com2": {}, "com3": {}, "com4": {}, "com5": {}, "com6": {}, "com7": {}, "com8": {}, "com9": {},
		"lpt1": {}, "lpt2": {}, "lpt3": {}, "lpt4": {}, "lpt5": {}, "lpt6": {}, "lpt7": {}, "lpt8": {}, "lpt9": {},
	}
	ignoredExactSegments = map[string]struct{}{
		"node_modules": {},
		".git":         {},
		"__macosx":     {},
		".ds_store":    {},
		"thumbs.db":    {},
		"desktop.ini":  {},
	}
	ignoredSuffixes = []string{
		".spdata.tmp",
		".spmem.tmp",
		".spmeta.tmp",
		".sptrim.tmp",
		".spsync.tmp",
	}
)

func IsValidUUID(raw string) bool {
	return uuidRe.MatchString(raw)
}

func NormalizeSHA256(raw string) (string, bool) {
	lower := strings.ToLower(strings.TrimSpace(raw))
	if len(lower) != 64 {
		return "", false
	}
	if _, err := hex.DecodeString(lower); err != nil {
		return "", false
	}
	return lower, true
}

func ValidateSpaceName(raw string) (string, error) {
	if !utf8.ValidString(raw) {
		return "", fmt.Errorf("%w: space name must be valid UTF-8", ErrInvalidArgument)
	}
	normalized := norm.NFC.String(raw)
	for _, r := range normalized {
		if r <= 0x1f || r == 0x7f || isBiDiControl(r) {
			return "", fmt.Errorf("%w: space name contains disallowed control characters", ErrInvalidArgument)
		}
	}
	trimmed := strings.TrimSpace(normalized)
	if trimmed == "" {
		return "", fmt.Errorf("%w: space name cannot be empty", ErrInvalidArgument)
	}
	if utf8.RuneCountInString(trimmed) > MaxSpaceNameCodePoints {
		return "", fmt.Errorf("%w: space name exceeds %d characters", ErrInvalidArgument, MaxSpaceNameCodePoints)
	}
	return trimmed, nil
}

func ValidateSyncPath(raw string) error {
	if raw == "" || len(raw) > MaxSyncPathBytes {
		return fmt.Errorf("%w: path length out of bounds", ErrInvalidPath)
	}
	if !utf8.ValidString(raw) {
		return fmt.Errorf("%w: path must be valid UTF-8", ErrInvalidPath)
	}
	if !norm.NFC.IsNormalString(raw) {
		return fmt.Errorf("%w: path must be Unicode NFC normalized", ErrInvalidPath)
	}
	if strings.HasPrefix(raw, "/") || strings.HasSuffix(raw, "/") || strings.Contains(raw, "\\") {
		return fmt.Errorf("%w: path must be relative POSIX format", ErrInvalidPath)
	}
	for _, r := range raw {
		if r <= 0x1f || r == 0x7f || isBiDiControl(r) {
			return fmt.Errorf("%w: path contains control characters", ErrInvalidPath)
		}
	}

	segments := strings.Split(raw, "/")
	lowerSegments := make([]string, len(segments))
	for i, seg := range segments {
		if seg == "" || seg == "." || seg == ".." {
			return fmt.Errorf("%w: invalid path segment %q", ErrInvalidPath, seg)
		}
		if strings.HasSuffix(seg, ".") || strings.HasSuffix(seg, " ") {
			return fmt.Errorf("%w: trailing dot or space in segment %q", ErrInvalidPath, seg)
		}
		if strings.ContainsAny(seg, `:*?"<>|`) {
			return fmt.Errorf("%w: forbidden character in segment %q", ErrInvalidPath, seg)
		}
		lower := strings.ToLower(seg)
		base := lower
		if dot := strings.IndexByte(lower, '.'); dot >= 0 {
			base = strings.TrimRight(lower[:dot], " ")
		}
		if _, reserved := windowsReserved[base]; reserved {
			return fmt.Errorf("%w: reserved device name in segment %q", ErrInvalidPath, seg)
		}
		if _, ignored := ignoredExactSegments[lower]; ignored {
			return fmt.Errorf("%w: excluded segment %q", ErrInvalidPath, seg)
		}
		if strings.HasPrefix(lower, ".tmp-skill-") || strings.Contains(lower, ".corrupt-") {
			return fmt.Errorf("%w: excluded temporary or corrupt segment %q", ErrInvalidPath, seg)
		}
		for _, suffix := range ignoredSuffixes {
			if strings.HasSuffix(lower, suffix) {
				return fmt.Errorf("%w: excluded temporary file %q", ErrInvalidPath, seg)
			}
		}
		lowerSegments[i] = lower
	}

	if lowerSegments[0] == ".spherse" {
		if !isAllowedSphersePath(lowerSegments) {
			return fmt.Errorf("%w: path inside .spherse is not in sync allowlist", ErrInvalidPath)
		}
	}
	return nil
}

func isAllowedSphersePath(lowerSegments []string) bool {
	n := len(lowerSegments)
	if n < 2 {
		return false
	}
	switch lowerSegments[1] {
	case "project.yaml", "theme.css":
		return n == 2
	case "skills", "generated-images":
		return n >= 3
	case "data":
		return n >= 4 && lowerSegments[2] == "cards"
	case "agents":
		if n < 4 {
			return false
		}
		slug := lowerSegments[2]
		if slug == "" || strings.HasPrefix(slug, ".") {
			return false
		}
		switch lowerSegments[3] {
		case "profile.md", "theme.css":
			return n == 4
		case "skills", "assets":
			return n >= 5
		case "memory":
			return n == 5 && (lowerSegments[4] == "core.md" || lowerSegments[4] == "entries.jsonl")
		default:
			return false
		}
	default:
		return false
	}
}

func isBiDiControl(r rune) bool {
	return (r >= 0x202a && r <= 0x202e) || (r >= 0x2066 && r <= 0x2069) || r == 0x200e || r == 0x200f
}

func PathAncestors(lowerPath string) []string {
	var out []string
	for i := 0; i < len(lowerPath); i++ {
		if lowerPath[i] == '/' {
			out = append(out, lowerPath[:i])
		}
	}
	return out
}

func HasPathPrefixCollision(lowerA, lowerB string) bool {
	if lowerA == lowerB {
		return true
	}
	if strings.HasPrefix(lowerA, lowerB+"/") {
		return true
	}
	return strings.HasPrefix(lowerB, lowerA+"/")
}

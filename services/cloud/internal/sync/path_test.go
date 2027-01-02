package sync

import (
	"strings"
	"testing"
)

func TestValidateSyncPath(t *testing.T) {
	allowed := []string{
		"AGENTS.md",
		"index.html",
		"notes/world.md",
		"widgets/board.data.json",
		".agents/skills/writer/SKILL.md",
		".spherse/project.yaml",
		".spherse/theme.css",
		".spherse/skills/my-skill/SKILL.md",
		".spherse/skills/my-skill/assets/ref.md",
		".spherse/data/cards/kanban.data.json",
		".spherse/generated-images/20270102120000-a1b2.png",
		".spherse/agents/helper-a1b2c3/profile.md",
		".spherse/agents/helper-a1b2c3/theme.css",
		".spherse/agents/helper-a1b2c3/skills/s1/SKILL.md",
		".spherse/agents/helper-a1b2c3/assets/avatar.png",
		".spherse/agents/helper-a1b2c3/memory/core.md",
		".spherse/agents/helper-a1b2c3/memory/entries.jsonl",
		"_sync-conflicts/20270102-120000-abcd/spherse/project.yaml",
	}
	for _, p := range allowed {
		if err := ValidateSyncPath(p); err != nil {
			t.Errorf("expected path %q to be allowed, got error: %v", p, err)
		}
	}

	rejected := []string{
		"",
		"/etc/passwd",
		"notes/",
		"a\\b.md",
		"../secret.md",
		"a/../b.md",
		"a//b.md",
		"a/./b.md",
		strings.Repeat("a", MaxSyncPathBytes+1),
		"file\x00.txt",
		"dir/\u202eevil.txt",
		"notes/file:stream.txt",
		"notes/file.txt.",
		"notes/file.txt ",
		"notes/CON.md",
		"notes/CON .txt",
		"notes/nul",
		"notes/cafe\u0301.md",
		"notes/a*b.md",
		"node_modules/pkg/index.js",
		".git/config",
		"dir/.DS_Store",
		"__MACOSX/file",
		"board.data.json.spdata.tmp",
		"notes.md.spsync.tmp",
		".spherse/plugins/evil/manifest.json",
		".SPHERSE/PLUGINS/evil/manifest.json",
		".spherse./plugins/evil/manifest.json",
		".spherse/agents/a1/mcp.json",
		".spherse/agents/a1/MCP.JSON",
		".spherse/agents/a1/sessions/s1/00000000.jsonl",
		".spherse/agents/a1/sessions.db",
		".spherse/agents/a1/memory/memory.db",
		".spherse/agents/a1/memory/entries.jsonl.corrupt-123",
		".spherse/agents/a1/triggers/index.yml",
		".spherse/agents/a1/triggers/logs.jsonl",
		".spherse/attachments/img.png",
		".spherse/tmp/tool-outputs/t1.txt",
		".spherse/unknown-future-cache/data.json",
		".spherse/.tmp-skill-abc/SKILL.md",
	}
	for _, p := range rejected {
		if err := ValidateSyncPath(p); err == nil {
			t.Errorf("expected path %q to be rejected, but it was allowed", p)
		}
	}
}

func TestHasPathPrefixCollision(t *testing.T) {
	if !HasPathPrefixCollision("foo", "foo/bar.md") {
		t.Fatalf("expected prefix collision between foo and foo/bar.md")
	}
	if !HasPathPrefixCollision("foo/bar.md", "foo") {
		t.Fatalf("expected symmetric prefix collision")
	}
	if HasPathPrefixCollision("foo", "foobar/baz.md") {
		t.Fatalf("unexpected collision between foo and foobar/baz.md")
	}
}

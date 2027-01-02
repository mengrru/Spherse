import { describe, expect, it } from "vitest";
import { memoryEntriesMerger } from "../mergers.js";
import {
  MAX_SYNC_PATH_BYTES,
  buildConflictPath,
  classifySyncPath,
  sanitizeCloudSpaceName,
} from "../path.js";
import { canonicalizeProjectYamlForSync, injectLocalProjectId } from "../project-yaml.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

describe("sync path classification & conflict naming", () => {
  it("matches server default-DENY .spherse allowlist and exclusions", () => {
    const allowed = [
      "AGENTS.md",
      "index.html",
      "notes/story.md",
      "widgets/board.data.json",
      ".agents/skills/writer/SKILL.md",
      ".spherse/project.yaml",
      ".spherse/theme.css",
      ".spherse/skills/s1/SKILL.md",
      ".spherse/data/cards/card.data.json",
      ".spherse/generated-images/20270102120000-a1b2.png",
      ".spherse/agents/helper-a1b2c3/profile.md",
      ".spherse/agents/helper-a1b2c3/theme.css",
      ".spherse/agents/helper-a1b2c3/skills/s1/SKILL.md",
      ".spherse/agents/helper-a1b2c3/assets/icon.png",
      ".spherse/agents/helper-a1b2c3/memory/core.md",
      ".spherse/agents/helper-a1b2c3/memory/entries.jsonl",
      "_sync-conflicts/20270102-120000-abcd/project.yaml",
    ];
    for (const p of allowed) {
      expect(classifySyncPath(p), p).toBe("sync");
    }

    const excluded = [
      "",
      "/abs.md",
      "dir/",
      "a\\b.md",
      "../escape.md",
      "notes/cafe\u0301.md",
      "notes/file:ads.txt",
      "notes/file.txt.",
      "notes/CON .txt",
      "notes/nul",
      "node_modules/pkg/index.js",
      ".git/HEAD",
      ".DS_Store",
      "board.data.json.spdata.tmp",
      "notes.md.spsync.tmp",
      ".spherse/plugins/evil/manifest.json",
      ".SPHERSE/PLUGINS/evil/manifest.json",
      ".spherse/agents/a1/mcp.json",
      ".spherse/agents/a1/sessions/s1/00000000.jsonl",
      ".spherse/agents/a1/triggers/index.yml",
      ".spherse/attachments/a.png",
      ".spherse/tmp/tool-outputs/1.txt",
      ".spherse/unknown/foo.json",
    ];
    for (const p of excluded) {
      expect(classifySyncPath(p), p).toBe("exclude");
    }
  });

  it("places user conflicts in-place (preserving .data.json) and .spherse conflicts in _sync-conflicts", () => {
    const ts = Date.UTC(2027, 0, 2, 12, 34, 56);
    const existing = new Set<string>();

    const c1 = buildConflictPath("notes/story.md", ts, "ab12-9999", existing);
    expect(c1).toBe("notes/story.conflict-20270102-123456-ab12.md");
    existing.add(c1.toLowerCase());
    expect(buildConflictPath("notes/story.md", ts, "ab12-9999", existing)).toBe(
      "notes/story.conflict-20270102-123456-ab12-2.md",
    );

    expect(buildConflictPath("widgets/kanban.data.json", ts, "ab12-9999", existing)).toBe(
      "widgets/kanban.conflict-20270102-123456-ab12.data.json",
    );

    expect(
      buildConflictPath(".spherse/agents/helper-1/profile.md", ts, "ab12-9999", existing),
    ).toBe("_sync-conflicts/20270102-123456-ab12/agents/helper-1/profile.md");

    const longPath = `deep/${"a".repeat(240)}/${"b".repeat(250)}.md`;
    const clamped = buildConflictPath(longPath, ts, "ab12-9999", existing);
    expect(enc.encode(clamped).byteLength).toBeLessThanOrEqual(MAX_SYNC_PATH_BYTES);
    expect(classifySyncPath(clamped)).toBe("sync");

    expect(sanitizeCloudSpaceName("  My\u0000Space\u202eName  ")).toBe("My Space Name");
    expect(sanitizeCloudSpaceName("a".repeat(80))?.length).toBe(64);
    expect(sanitizeCloudSpaceName("   ")).toBeUndefined();
  });
});

describe("project.yaml id preservation", () => {
  it("strips local id deterministically and injects target local id on pull", () => {
    const a = canonicalizeProjectYamlForSync(
      enc.encode("id: localA11\nname: My Space\ncreated: 100\nwelcomePage:\n  path: index.html\n"),
    );
    const b = canonicalizeProjectYamlForSync(
      enc.encode("welcomePage:\n  path: index.html\ncreated: 100\nname: My Space\nid: localB22\n"),
    );
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(dec.decode(a.bytes)).toBe(dec.decode(b.bytes));
      expect(dec.decode(a.bytes)).not.toContain("localA11");
      const hydrated = injectLocalProjectId(a.bytes, "deviceB9");
      expect(hydrated.ok).toBe(true);
      if (hydrated.ok) {
        expect(hydrated.yaml).toContain("id: deviceB9");
        expect(hydrated.name).toBe("My Space");
      }
    }

    expect(canonicalizeProjectYamlForSync(enc.encode(":::invalid:::\n\t[")).ok).toBe(false);
    expect(injectLocalProjectId(enc.encode("- not-a-map"), "id1").ok).toBe(false);
  });
});

describe("memoryEntriesMerger", () => {
  it("deterministically merges concurrent upserts, deletes, and equal-timestamp ties", () => {
    const lineA1 = JSON.stringify({
      v: 1,
      op: "upsert",
      opId: "op-1",
      id: "m1",
      time: 100,
      content: "shared fact",
      tags: ["a"],
      kind: "fact",
      source: null,
      createdAt: 100,
      updatedAt: 100,
    });
    const lineLocalOnly = JSON.stringify({
      v: 1,
      op: "upsert",
      opId: "op-2",
      id: "m2",
      time: 200,
      content: "local fact",
      tags: [],
      kind: "fact",
      source: null,
      createdAt: 200,
      updatedAt: 200,
    });
    const lineRemoteOnly = JSON.stringify({
      v: 1,
      op: "upsert",
      opId: "op-3",
      id: "m3",
      time: 250,
      content: "remote fact",
      tags: [],
      kind: "fact",
      source: null,
      createdAt: 250,
      updatedAt: 250,
    });
    const lineTieUpsert = JSON.stringify({
      v: 1,
      op: "upsert",
      opId: "op-4u",
      id: "m4",
      time: 300,
      content: "tie",
      tags: [],
      kind: "fact",
      source: null,
      createdAt: 300,
      updatedAt: 300,
    });
    const lineTieDelete = JSON.stringify({
      v: 1,
      op: "delete",
      opId: "op-4d",
      id: "m4",
      time: 300,
    });

    const local = enc.encode(`${lineA1}\n${lineLocalOnly}\n${lineTieUpsert}\n`);
    const remote = enc.encode(`${lineA1}\n${lineRemoteOnly}\n${lineTieDelete}\n`);

    const m1 = memoryEntriesMerger.merge({
      relPath: ".spherse/agents/a1/memory/entries.jsonl",
      base: null,
      local,
      remote,
    });
    const m2 = memoryEntriesMerger.merge({
      relPath: ".spherse/agents/a1/memory/entries.jsonl",
      base: null,
      local: remote,
      remote: local,
    });

    expect(m1.kind).toBe("merged");
    expect(m2.kind).toBe("merged");
    if (m1.kind === "merged" && m2.kind === "merged") {
      expect(dec.decode(m1.bytes)).toBe(dec.decode(m2.bytes));
      const rows = dec
        .decode(m1.bytes)
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { id: string; op: string });
      expect(rows.map((r) => `${r.id}:${r.op}`)).toEqual(["m1:upsert", "m2:upsert", "m3:upsert", "m4:delete"]);
    }
  });

  it("falls back to conflict copy on unsupported future version", () => {
    const future = enc.encode(`${JSON.stringify({ v: 99, op: "upsert", opId: "o", id: "1", time: 1 })}\n`);
    const res = memoryEntriesMerger.merge({
      relPath: ".spherse/agents/a1/memory/entries.jsonl",
      base: null,
      local: future,
      remote: enc.encode(""),
    });
    expect(res.kind).toBe("conflict");
  });
});

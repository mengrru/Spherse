import { describe, expect, it } from "vitest";
import {
  llmAccessPolicy,
  serverAccessPolicy,
} from "../../../services/access/access-policy.js";
import { categorizePath, type PathCategory, type PathRule } from "../../../services/access/path-category.js";
import { AccessDeniedError } from "../../../errors.js";

const PROJECT_ROOT = "/tmp/spherse-access-test";


interface MatrixRow {
  category: PathCategory;
  path: string;
  llmRead: boolean;
  llmWrite: boolean;
  srvRead: boolean;
  srvWrite: boolean;
}

const MATRIX: MatrixRow[] = [
  { category: "userFiles", path: "lore/timeline.md", llmRead: true, llmWrite: true, srvRead: true, srvWrite: true },
  { category: "rootIndex", path: "AGENTS.md", llmRead: true, llmWrite: true, srvRead: true, srvWrite: true },
  { category: "projectConfig", path: ".spherse/project.yaml", llmRead: true, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "projectTheme", path: ".spherse/theme.css", llmRead: true, llmWrite: true, srvRead: true, srvWrite: true },
  { category: "generatedImages", path: ".spherse/generated-images/img.png", llmRead: true, llmWrite: false, srvRead: true, srvWrite: false },
  { category: "attachments", path: ".spherse/attachments/img.png", llmRead: true, llmWrite: false, srvRead: true, srvWrite: true },
  { category: "skills", path: ".spherse/skills/my-skill/SKILL.md", llmRead: true, llmWrite: true, srvRead: true, srvWrite: true },
  { category: "agentProfile", path: ".spherse/agents/bot-abc123/profile.md", llmRead: true, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "agentTheme", path: ".spherse/agents/bot-abc123/theme.css", llmRead: true, llmWrite: true, srvRead: true, srvWrite: false },
  { category: "agentMcp", path: ".spherse/agents/bot-abc123/mcp.json", llmRead: false, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "agentSessions", path: ".spherse/agents/bot-abc123/sessions.db", llmRead: false, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "agentSessions", path: ".spherse/agents/bot-abc123/sessions.db-wal", llmRead: false, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "agentSessions", path: ".spherse/agents/bot-abc123/sessions.db-shm", llmRead: false, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "agentSessions", path: ".spherse/agents/bot-abc123/sessions/s1/00000000.jsonl", llmRead: false, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "agentSessions", path: ".spherse/agents/bot-abc123/sessions.migrating/s1/meta.json", llmRead: false, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "agentSkills", path: ".spherse/agents/bot-abc123/skills/my-skill/SKILL.md", llmRead: true, llmWrite: true, srvRead: true, srvWrite: true },
  { category: "agentAssets", path: ".spherse/agents/bot-abc123/assets/bg.png", llmRead: true, llmWrite: true, srvRead: true, srvWrite: false },
  { category: "agentAssets", path: ".spherse/agents/bot-abc123/assets", llmRead: true, llmWrite: true, srvRead: true, srvWrite: false },
  { category: "spherseOther", path: ".spherse/agents/bot-abc123/assetsy/bg.png", llmRead: true, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "agentTriggers", path: ".spherse/agents/bot-abc123/triggers/index.yml", llmRead: true, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "toolOutputs", path: ".spherse/tmp", llmRead: true, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "toolOutputs", path: ".spherse/tmp/tool-outputs/s1/call1.txt", llmRead: true, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "spherseMetaDir", path: ".spherse", llmRead: true, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "agentsRoot", path: ".spherse/agents", llmRead: true, llmWrite: false, srvRead: false, srvWrite: false },
  { category: "spherseOther", path: ".spherse/unknown.txt", llmRead: true, llmWrite: false, srvRead: false, srvWrite: false },
];

describe("access policy matrix", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, []);
  const srv = serverAccessPolicy(PROJECT_ROOT);

  it.each(MATRIX)(
    "$category ($path) is categorized correctly and matches the policy matrix",
    (row) => {
      expect(categorizePath(row.path)).toBe(row.category);

      expect(llm.canRead(row.path)).toBe(row.llmRead);
      expect(llm.canWrite(row.path)).toBe(row.llmWrite);
      expect(srv.canRead(row.path)).toBe(row.srvRead);
      expect(srv.canWrite(row.path)).toBe(row.srvWrite);
    },
  );
});

describe("serverAccessPolicy skills category", () => {
  const srv = serverAccessPolicy(PROJECT_ROOT);

  it("allows read and write of a skill file under .spherse/skills", () => {
    expect(srv.canRead(".spherse/skills/x/SKILL.md")).toBe(true);
    expect(srv.canWrite(".spherse/skills/x/SKILL.md")).toBe(true);
  });

  it("allows read and write of the .spherse/skills directory itself", () => {
    expect(srv.canRead(".spherse/skills")).toBe(true);
    expect(srv.canWrite(".spherse/skills")).toBe(true);
  });
});

describe("serverAccessPolicy rejects non-skills .spherse paths", () => {
  const srv = serverAccessPolicy(PROJECT_ROOT);

  it.each([
    ".spherse/project.yaml",
    ".spherse/agents/myagent/profile.md",
    ".spherse/agents/myagent/sessions.db",
  ])("rejects read and write of %s", (p) => {
    expect(srv.canRead(p)).toBe(false);
    expect(srv.canWrite(p)).toBe(false);
  });
});

describe("llmAccessPolicy denied paths", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, ["secrets"]);

  it("blocks both read and write of a file under a denied directory", () => {
    expect(llm.canRead("secrets/key.md")).toBe(false);
    expect(llm.canWrite("secrets/key.md")).toBe(false);
  });

  it("blocks nested files under a denied directory (recursive)", () => {
    expect(llm.canRead("secrets/sub/deeper/key.md")).toBe(false);
    expect(llm.canWrite("secrets/sub/deeper/key.md")).toBe(false);
  });

  it("blocks the denied directory entry itself", () => {
    expect(llm.canRead("secrets")).toBe(false);
  });

  it("does not affect sibling paths outside the denied directory", () => {
    expect(llm.canRead("lore/timeline.md")).toBe(true);
    expect(llm.canWrite("lore/timeline.md")).toBe(true);
  });

  it("does not block a path that merely starts with the denied prefix string", () => {
    expect(llm.canRead("secrets-vault/note.md")).toBe(true);
  });
});

describe("serverAccessPolicy is not affected by denied paths", () => {
  const srv = serverAccessPolicy(PROJECT_ROOT);

  it("allows reading and writing user files that LLM would deny", () => {
    expect(srv.canRead("secrets/key.md")).toBe(true);
    expect(srv.canWrite("secrets/key.md")).toBe(true);
  });
});

describe("path traversal protection", () => {
  it("llmAccessPolicy.read throws AccessDeniedError for escaping paths", () => {
    const llm = llmAccessPolicy(PROJECT_ROOT, []);
    expect(() => llm.assertRead("../outside.md")).toThrow(AccessDeniedError);
    expect(() => llm.assertWrite("../outside.md")).toThrow(AccessDeniedError);
  });

  it("serverAccessPolicy.read throws AccessDeniedError for escaping paths", () => {
    const srv = serverAccessPolicy(PROJECT_ROOT);
    expect(() => srv.assertRead("../outside.md")).toThrow(AccessDeniedError);
    expect(() => srv.assertWrite("../outside.md")).toThrow(AccessDeniedError);
  });

  it("canRead returns false for escaping paths", () => {
    const llm = llmAccessPolicy(PROJECT_ROOT, []);
    expect(llm.canRead("../outside.md")).toBe(false);
  });
});

describe("throwing vs non-throwing behavior", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, ["secrets"]);

  it("read() throws AccessDeniedError on a denied path while canRead() returns false", () => {
    expect(() => llm.assertRead("secrets/key.md")).toThrow(AccessDeniedError);
    expect(llm.canRead("secrets/key.md")).toBe(false);
  });

  it("write() throws AccessDeniedError on a category not permitted for write", () => {
    expect(() => llm.assertWrite(".spherse/project.yaml")).toThrow(AccessDeniedError);
    expect(llm.canWrite(".spherse/project.yaml")).toBe(false);
  });

  it("read() does not throw for an allowed path", () => {
    expect(() => llm.assertRead("lore/timeline.md")).not.toThrow();
  });
});

describe("llmAccessPolicy rootIndex direct write", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, []);

  it("allows write and edit (direct write) of AGENTS.md including case variants", () => {
    expect(llm.canWrite("AGENTS.md")).toBe(true);
    expect(llm.canWrite("agents.md")).toBe(true);
    expect(() => llm.assertWrite("AGENTS.md")).not.toThrow();
  });
});

describe("llmAccessPolicy transfer destinations (copy/move dest)", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, []);

  it("rejects AGENTS.md and its case variants as transfer destination", () => {
    expect(llm.canTransferDest("AGENTS.md")).toBe(false);
    expect(llm.canTransferDest("agents.md")).toBe(false);
    expect(() => llm.assertTransferDest("AGENTS.md")).toThrow(/transfer destination of "AGENTS\.md" \(category "rootIndex"\)/);
  });

  it("allows userFiles and other direct-write categories as transfer destination", () => {
    expect(llm.canTransferDest("lore/timeline.md")).toBe(true);
    expect(llm.canTransferDest("CHANGELOG.md")).toBe(true);
    expect(llm.canTransferDest(".spherse/theme.css")).toBe(true);
    expect(llm.canTransferDest(".spherse/skills/my-skill/SKILL.md")).toBe(true);
  });

  it("still rejects protected .spherse paths as transfer destination", () => {
    expect(llm.canTransferDest(".spherse/project.yaml")).toBe(false);
    expect(llm.canTransferDest(".spherse/agents/bot-abc123/profile.md")).toBe(false);
  });
});

describe("llmAccessPolicy move sources", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, []);

  it("rejects AGENTS.md and its case variants as move source (cannot be moved away)", () => {
    expect(llm.canMoveSource("AGENTS.md")).toBe(false);
    expect(llm.canMoveSource("agents.md")).toBe(false);
    expect(() => llm.assertMoveSource("AGENTS.md")).toThrow(/move source of "AGENTS\.md" \(category "rootIndex"\)/);
  });

  it("allows userFiles as move source", () => {
    expect(llm.canMoveSource("lore/timeline.md")).toBe(true);
    expect(llm.canMoveSource("lore")).toBe(true);
    expect(llm.canMoveSource("CHANGELOG.md")).toBe(true);
  });

  it("rejects non-writable .spherse categories as move source", () => {
    expect(llm.canMoveSource(".spherse/attachments/img.png")).toBe(false);
    expect(llm.canMoveSource(".spherse/project.yaml")).toBe(false);
    expect(llm.canMoveSource(".spherse")).toBe(false);
    expect(llm.canMoveSource(".spherse/agents")).toBe(false);
    expect(llm.canMoveSource(".spherse/agents/bot-abc123")).toBe(false);
  });

  it("still rejects unreadable and temp categories as move source", () => {
    expect(llm.canMoveSource(".spherse/agents/bot-abc123/mcp.json")).toBe(false);
    expect(llm.canMoveSource(".spherse/agents/bot-abc123/sessions.db")).toBe(false);
    expect(llm.canMoveSource(".spherse/tmp")).toBe(false);
    expect(llm.canMoveSource(".spherse/tmp/tool-outputs/s1/c1.txt")).toBe(false);
  });
});

describe("llmAccessPolicy denied paths apply to transfer and move kinds", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, ["secrets"]);

  it("blocks transfer destination and move source under a denied directory", () => {
    expect(llm.canTransferDest("secrets/key.md")).toBe(false);
    expect(llm.canMoveSource("secrets/key.md")).toBe(false);
  });
});

describe("serverAccessPolicy transfer and move kinds mirror SRV_WRITE", () => {
  const srv = serverAccessPolicy(PROJECT_ROOT);

  it("allows AGENTS.md and user files as transfer destination and move source", () => {
    expect(srv.canTransferDest("AGENTS.md")).toBe(true);
    expect(srv.canMoveSource("AGENTS.md")).toBe(true);
    expect(srv.canTransferDest("lore/timeline.md")).toBe(true);
    expect(srv.canMoveSource("lore/timeline.md")).toBe(true);
  });

  it("still rejects non-skills .spherse paths", () => {
    expect(srv.canTransferDest(".spherse/project.yaml")).toBe(false);
    expect(srv.canMoveSource(".spherse/project.yaml")).toBe(false);
  });
});

const ABSOLUTE = (relativePath: string): string => `${PROJECT_ROOT}/${relativePath}`;
const BACKSLASH = (relativePath: string): string => relativePath.replace(/\//g, "\\");

describe("access policy judges the canonical form (absolute in-root spellings)", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, []);
  const srv = serverAccessPolicy(PROJECT_ROOT);

  it.each(MATRIX)(
    "gives the absolute spelling of $path the same verdict as the relative one",
    (row) => {
      const p = ABSOLUTE(row.path);

      expect(llm.canRead(p)).toBe(row.llmRead);
      expect(llm.canWrite(p)).toBe(row.llmWrite);
      expect(srv.canRead(p)).toBe(row.srvRead);
      expect(srv.canWrite(p)).toBe(row.srvWrite);
    },
  );

  it.each([
    ".spherse/agents/bot-abc123/mcp.json",
    ".spherse/agents/bot-abc123/memory/core.md",
    ".spherse/agents/bot-abc123/sessions.db",
  ])("denies LLM read of non-readable meta path %s given as an absolute path", (relativePath) => {
    const p = ABSOLUTE(relativePath);
    expect(() => llm.assertRead(p)).toThrow(AccessDeniedError);
    expect(llm.canRead(p)).toBe(false);
    expect(llm.canWrite(p)).toBe(false);
  });

  it.each([
    ".spherse/agents/bot-abc123/mcp.json",
    ".spherse/plugins/evil/manifest.json",
    ".spherse/project.yaml",
    ".spherse/agents/bot-abc123/profile.md",
    ".spherse/agents/bot-abc123/memory/core.md",
  ])("denies LLM write of meta path %s given as an absolute path", (relativePath) => {
    const p = ABSOLUTE(relativePath);
    expect(() => llm.assertWrite(p)).toThrow(AccessDeniedError);
    expect(llm.canWrite(p)).toBe(false);
  });

  it("lets the relative spelling decide too: readable meta categories stay readable", () => {
    expect(llm.canRead(ABSOLUTE(".spherse/plugins/evil/manifest.json"))).toBe(true);
    expect(llm.canRead(".spherse/plugins/evil/manifest.json")).toBe(true);
    expect(llm.canRead(ABSOLUTE(".spherse/project.yaml"))).toBe(true);
  });

  it("keeps denial reasons identical to the relative spelling", () => {
    expect(() => llm.assertRead(ABSOLUTE(".spherse/agents/bot-abc123/mcp.json"))).toThrow(
      /read of ".*\/\.spherse\/agents\/bot-abc123\/mcp\.json" \(category "agentMcp"\) is not permitted/,
    );
    expect(() => llm.assertWrite(ABSOLUTE(".spherse/agents/bot-abc123/profile.md"))).toThrow(
      /category "agentProfile"/,
    );
    expect(() => srv.assertWrite(ABSOLUTE(".spherse/project.yaml"))).toThrow(/category "projectConfig"/);
  });

  it("allows the absolute spelling of LLM-writable categories", () => {
    expect(() => llm.assertWrite(ABSOLUTE("docs/a.md"))).not.toThrow();
    expect(() => llm.assertWrite(ABSOLUTE("CHANGELOG.md"))).not.toThrow();
    expect(() => llm.assertWrite(ABSOLUTE("AGENTS.md"))).not.toThrow();
    expect(() => llm.assertWrite(ABSOLUTE(".spherse/agents/bot-abc123/skills/s/SKILL.md"))).not.toThrow();
  });

  it("applies move-source and transfer-destination rules to absolute spellings", () => {
    expect(() => llm.assertMoveSource(ABSOLUTE("AGENTS.md"))).toThrow(/move source/);
    expect(() => llm.assertTransferDest(ABSOLUTE("AGENTS.md"))).toThrow(/transfer destination/);
    expect(llm.canMoveSource(ABSOLUTE(".spherse/agents/bot-abc123/mcp.json"))).toBe(false);
  });
});

describe("access policy judges the canonical form (backslash spellings)", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, []);
  const srv = serverAccessPolicy(PROJECT_ROOT);

  it.each(MATRIX)(
    "gives the backslash spelling of $path the same verdict as the forward-slash one",
    (row) => {
      const p = BACKSLASH(row.path);

      expect(llm.canRead(p)).toBe(row.llmRead);
      expect(llm.canWrite(p)).toBe(row.llmWrite);
      expect(srv.canRead(p)).toBe(row.srvRead);
      expect(srv.canWrite(p)).toBe(row.srvWrite);
    },
  );

  it("denies meta paths spelled with backslashes", () => {
    expect(() => llm.assertRead(".spherse\\agents\\bot-abc123\\mcp.json")).toThrow(/category "agentMcp"/);
    expect(() => llm.assertWrite(".spherse\\plugins\\evil\\manifest.json")).toThrow(/not permitted/);
    expect(() => srv.assertWrite(".spherse\\project.yaml")).toThrow(/not permitted/);
  });

  it("denies backslash traversal out of the project", () => {
    expect(() => llm.assertRead("..\\outside.md")).toThrow(AccessDeniedError);
    expect(llm.canWrite("notes\\..\\..\\outside.md")).toBe(false);
  });
});

describe("access policy denied paths with non-canonical spellings", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, ["secrets"]);

  it("blocks absolute in-root paths under a denied directory for every action", () => {
    expect(() => llm.assertRead(`${PROJECT_ROOT}/secrets/key.md`)).toThrow(
      /blocked by denied path "secrets"/,
    );
    expect(() => llm.assertWrite(`${PROJECT_ROOT}/secrets/sub/deeper/key.md`)).toThrow(
      /blocked by denied path "secrets"/,
    );
    expect(llm.canTransferDest(`${PROJECT_ROOT}/secrets`)).toBe(false);
    expect(llm.canMoveSource(`${PROJECT_ROOT}/secrets/key.md`)).toBe(false);
  });

  it("blocks dot-segment and backslash spellings of a denied path", () => {
    expect(llm.canRead("./secrets/../secrets/key.md")).toBe(false);
    expect(llm.canRead("secrets\\key.md")).toBe(false);
    expect(llm.canRead(`${PROJECT_ROOT}\\secrets\\key.md`)).toBe(false);
  });

  it("keeps allowed paths allowed under absolute spellings", () => {
    expect(llm.canRead(`${PROJECT_ROOT}/secrets-vault/note.md`)).toBe(true);
    expect(llm.canRead(`${PROJECT_ROOT}/lore/timeline.md`)).toBe(true);
  });

  it("is still not affected for the server policy", () => {
    const srv = serverAccessPolicy(PROJECT_ROOT);
    expect(srv.canRead(`${PROJECT_ROOT}/secrets/key.md`)).toBe(true);
  });
});

describe("access policy PathRule matches the canonical form", () => {
  const RULE: PathRule = {
    match: /^\.spherse\/agents\/[^/]+\/memory\.jsonl$/,
    category: "memory",
    llm: { read: true, write: false },
  };
  const llm = llmAccessPolicy(PROJECT_ROOT, [], [RULE]);

  it("applies the rule to absolute and backslash spellings alike", () => {
    expect(llm.canRead(ABSOLUTE(".spherse/agents/abc/memory.jsonl"))).toBe(true);
    expect(() => llm.assertWrite(ABSOLUTE(".spherse/agents/abc/memory.jsonl"))).toThrow(
      /category "memory"/,
    );
    expect(llm.canWrite(".spherse\\agents\\abc\\memory.jsonl")).toBe(false);
  });

  it("does not let a rule be bypassed or widened by the spelling", () => {
    expect(llm.canRead(ABSOLUTE(".spherse/agents/abc/profile.md"))).toBe(true);
    expect(llm.canWrite(ABSOLUTE(".spherse/agents/abc/profile.md"))).toBe(false);
    expect(llm.canRead(`${PROJECT_ROOT}/../.spherse/agents/abc/memory.jsonl`)).toBe(false);
  });
});

describe("access policy rejects absolute paths outside the project root", () => {
  const llm = llmAccessPolicy(PROJECT_ROOT, []);
  const srv = serverAccessPolicy(PROJECT_ROOT);

  it("throws AccessDeniedError for out-of-root absolute paths", () => {
    expect(() => llm.assertRead("/etc/passwd")).toThrow("Path traversal denied: /etc/passwd");
    expect(() => llm.assertWrite("/etc/passwd")).toThrow(AccessDeniedError);
    expect(() => srv.assertRead("/tmp/spherse-access-test-bak/secret.md")).toThrow(
      "Path traversal denied: /tmp/spherse-access-test-bak/secret.md",
    );
    expect(() => srv.assertWrite(`${PROJECT_ROOT}-bak/secret.md`)).toThrow(AccessDeniedError);
  });

  it("returns false from the non-throwing checks", () => {
    expect(llm.canRead("/etc/passwd")).toBe(false);
    expect(llm.canWrite("/etc/passwd")).toBe(false);
    expect(srv.canRead("/etc/passwd")).toBe(false);
  });

  it("rejects drive-absolute paths it cannot place inside the project", () => {
    expect(() => llm.assertRead("C:\\Users\\me\\project\\notes\\a.md")).toThrow(AccessDeniedError);
    expect(llm.canWrite("C:/Users/me/project/notes/a.md")).toBe(false);
  });
});

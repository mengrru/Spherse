import { describe, expect, it } from "vitest";
import { categorizePath } from "../../../services/access/path-category.js";


describe("categorizePath", () => {
  it("classifies the root index and changelog by exact match", () => {
    expect(categorizePath("AGENTS.md")).toBe("rootIndex");
    expect(categorizePath("CHANGELOG.md")).toBe("changelog");
  });

  it("matches rootIndex case-insensitively for case-insensitive filesystems", () => {
    expect(categorizePath("agents.md")).toBe("rootIndex");
    expect(categorizePath("Agents.md")).toBe("rootIndex");
    expect(categorizePath("AGENTS.MD")).toBe("rootIndex");
  });

  it("keeps other builtin categories case-sensitive (known platform edge)", () => {
    expect(categorizePath("CHANGELOG.MD")).toBe("userFiles");
    expect(categorizePath("changelog.md")).toBe("userFiles");
    expect(categorizePath(".SPHERSE/project.yaml")).toBe("userFiles");
  });

  it("classifies project config and theme", () => {
    expect(categorizePath(".spherse/project.yaml")).toBe("projectConfig");
    expect(categorizePath(".spherse/theme.css")).toBe("projectTheme");
  });

  it("classifies generated-images dir and its contents", () => {
    expect(categorizePath(".spherse/generated-images")).toBe("generatedImages");
    expect(categorizePath(".spherse/generated-images/hero.png")).toBe(
      "generatedImages",
    );
  });

  it("classifies attachments dir and its contents", () => {
    expect(categorizePath(".spherse/attachments")).toBe("attachments");
    expect(categorizePath(".spherse/attachments/photo.png")).toBe("attachments");
  });

  it("classifies skills dir and its contents", () => {
    expect(categorizePath(".spherse/skills")).toBe("skills");
    expect(categorizePath(".spherse/skills/my-skill/SKILL.md")).toBe("skills");
  });

  it("classifies agent files under an agent-id subdirectory", () => {
    expect(categorizePath(".spherse/agents/historian-abc123/profile.md")).toBe(
      "agentProfile",
    );
    expect(categorizePath(".spherse/agents/historian-abc123/theme.css")).toBe(
      "agentTheme",
    );
    expect(categorizePath(".spherse/agents/historian-abc123/mcp.json")).toBe(
      "agentMcp",
    );
    expect(categorizePath(".spherse/agents/historian-abc123/sessions.db")).toBe(
      "agentSessions",
    );
  });

  it("classifies session db sidecar files as agentSessions", () => {
    expect(categorizePath(".spherse/agents/historian-abc123/sessions.db-wal")).toBe(
      "agentSessions",
    );
    expect(categorizePath(".spherse/agents/historian-abc123/sessions.db-shm")).toBe(
      "agentSessions",
    );
  });

  it("classifies JSONL session directories, chunks, meta, and migrating dirs as agentSessions", () => {
    expect(categorizePath(".spherse/agents/historian-abc123/sessions")).toBe("agentSessions");
    expect(categorizePath(".spherse/agents/historian-abc123/sessions/s1/meta.json")).toBe(
      "agentSessions",
    );
    expect(categorizePath(".spherse/agents/historian-abc123/sessions/s1/00000000.jsonl")).toBe(
      "agentSessions",
    );
    expect(categorizePath(".spherse/agents/historian-abc123/sessions/s1/meta.json.spmeta.tmp")).toBe(
      "agentSessions",
    );
    expect(categorizePath(".spherse/agents/historian-abc123/sessions.migrating/s1/meta.json")).toBe(
      "agentSessions",
    );
    expect(categorizePath(".spherse/agents/historian-abc123/sessionsy/notes.md")).toBe(
      "spherseOther",
    );
  });

  it("classifies both agent trigger filenames", () => {
    expect(categorizePath(".spherse/agents/historian-abc123/triggers/index.yml")).toBe(
      "agentTriggers",
    );
    expect(
      categorizePath(".spherse/agents/historian-abc123/triggers/logs.jsonl"),
    ).toBe("agentTriggerLogs");
  });

  it("classifies agent-level skills directory", () => {
    expect(categorizePath(".spherse/agents/historian-abc123/skills")).toBe(
      "agentSkills",
    );
    expect(
      categorizePath(".spherse/agents/historian-abc123/skills/my-skill/SKILL.md"),
    ).toBe("agentSkills");
    expect(
      categorizePath(".spherse/agents/historian-abc123/skills/my-skill/references/foo.md"),
    ).toBe("agentSkills");
  });

  it("classifies agent-level assets directory", () => {
    expect(categorizePath(".spherse/agents/historian-abc123/assets")).toBe(
      "agentAssets",
    );
    expect(
      categorizePath(".spherse/agents/historian-abc123/assets/bg.png"),
    ).toBe("agentAssets");
    expect(
      categorizePath(".spherse/agents/historian-abc123/assets/fonts/main.woff2"),
    ).toBe("agentAssets");
  });

  it("classifies .spherse directory itself as spherseMetaDir", () => {
    expect(categorizePath(".spherse")).toBe("spherseMetaDir");
  });

  it("classifies .spherse/agents directory as agentsRoot", () => {
    expect(categorizePath(".spherse/agents")).toBe("agentsRoot");
  });

  it("falls back to spherseOther for unknown files under .spherse/", () => {
    expect(categorizePath(".spherse/random.md")).toBe("spherseOther");
    expect(categorizePath(".spherse/foo/bar.json")).toBe("spherseOther");
  });

  it("classifies non-.spherse files as userFiles", () => {
    expect(categorizePath("docs/guide.md")).toBe("userFiles");
    expect(categorizePath("notes/secret.md")).toBe("userFiles");
    expect(categorizePath("README.md")).toBe("userFiles");
  });

  it("does not treat index lookalikes as rootIndex", () => {
    expect(categorizePath("AGENTS.md.bak")).toBe("userFiles");
    expect(categorizePath("AGENTS")).toBe("userFiles");
  });

  it("does not treat .spherse-prefixed siblings as spherse paths", () => {
    expect(categorizePath(".spherse-copy/secret.md")).toBe("userFiles");
    expect(categorizePath(".spherse-backup")).toBe("userFiles");
    expect(categorizePath(".sphersegenerated-images/x.png")).toBe("userFiles");
  });

  it("requires an agent-id segment and does not match files directly in the agents dir", () => {
    expect(categorizePath(".spherse/agents/profile.md")).toBe("spherseOther");
    expect(categorizePath(".spherse/agents/sessions.db")).toBe("spherseOther");
    expect(categorizePath(".spherse/agents/bot/sub/profile.md")).toBe("spherseOther");
  });

  it("normalizes backslash separators", () => {
    expect(
      categorizePath(".spherse\\agents\\historian-abc123\\profile.md"),
    ).toBe("agentProfile");
    expect(categorizePath(".spherse\\project.yaml")).toBe("projectConfig");
  });

  it("strips a leading ./ prefix", () => {
    expect(categorizePath("./AGENTS.md")).toBe("rootIndex");
    expect(categorizePath("./.spherse/project.yaml")).toBe("projectConfig");
    expect(categorizePath("./.spherse/agents/bot/profile.md")).toBe("agentProfile");
  });
});

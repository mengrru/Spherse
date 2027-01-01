import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError } from "../../../errors.js";
import { llmAccessPolicy, serverAccessPolicy } from "../../../services/access/access-policy.js";
import { isReservedDenyPath, normalizeDeniedPath, normalizeDeniedPaths } from "../../../services/access/denied-paths.js";
import { categorizePath, ruleForPath, type PathRule } from "../../../services/access/path-category.js";
import { assertUploadTargetPath } from "../../../services/project/upload.js";
import {
  isProjectMetaPath,
  normalizePolicyPath,
  normalizePolicySegment,
} from "../../../utils/path-safety.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";

const ROOT = "/tmp/spherse-access-sec";

describe("normalizePolicySegment and normalizePolicyPath", () => {
  it("strips NTFS ADS suffixes and trailing dots/spaces while preserving leading dots and all-dot names", () => {
    expect(normalizePolicySegment(".spherse.")).toBe(".spherse");
    expect(normalizePolicySegment(".spherse ")).toBe(".spherse");
    expect(normalizePolicySegment(".spherse::$DATA")).toBe(".spherse");
    expect(normalizePolicySegment(".spherse. :$DATA")).toBe(".spherse");
    expect(normalizePolicySegment("AGENTS.md.")).toBe("AGENTS.md");
    expect(normalizePolicySegment("AGENTS.md::$DATA")).toBe("AGENTS.md");
    expect(normalizePolicySegment("..foo.")).toBe("..foo");
    expect(normalizePolicySegment("...")).toBe("...");
    expect(normalizePolicySegment(". ")).toBe(". ");
    expect(normalizePolicySegment("::$DATA")).toBe("::$DATA");
  });

  it("handles empty, dot, and nested paths without collapsing all-dot segments", () => {
    expect(normalizePolicyPath("")).toBe("");
    expect(normalizePolicyPath(".")).toBe("");
    expect(normalizePolicyPath("./")).toBe("");
    expect(normalizePolicyPath("notes/...")).toBe("notes/...");
    expect(normalizePolicyPath(".spherse./agents /bot/MCP.JSON::$DATA")).toBe(".spherse/agents/bot/MCP.JSON");
  });
});

describe("case-insensitive and Windows NTFS categorization", () => {
  it.each([
    [".SPHERSE", "spherseMetaDir"],
    [".Spherse.", "spherseMetaDir"],
    [".spherse::$DATA", "spherseMetaDir"],
    [".SPHERSE/project.yaml", "projectConfig"],
    [".spherse/PROJECT.YAML", "projectConfig"],
    [".spherse./project.yaml::$DATA", "projectConfig"],
    [".Spherse/agents", "agentsRoot"],
    [".spherse/AGENTS.", "agentsRoot"],
    [".Spherse/agents/bot/mcp.json", "agentMcp"],
    [".spherse/agents/bot/MCP.JSON", "agentMcp"],
    [".spherse./agents/bot/mcp.json::$DATA", "agentMcp"],
    [".spherse/agents/bot/mcp.json. ", "agentMcp"],
    [".Spherse/agents/bot/Sessions/s1/00000000.jsonl", "agentSessions"],
    [".spherse/agents/bot/SESSIONS.DB", "agentSessions"],
    [".spherse/agents/bot/Memory/core.md", "agentMemory"],
    [".SPHERSE/plugins/pwn/index.mjs", "spherseOther"],
    [".spherse/agents/bot/PROFILE.MD", "agentProfile"],
    [".spherse/agents/bot/Triggers/INDEX.YML", "agentTriggers"],
    ["AGENTS.md.", "rootIndex"],
    ["agents.md::$DATA", "rootIndex"],
    ["Agents.MD ", "rootIndex"],
  ])("categorizes %s as %s", (input, expected) => {
    expect(categorizePath(input)).toBe(expected);
  });

  it("does not misclassify ordinary user files or siblings", () => {
    expect(categorizePath("README.MD")).toBe("userFiles");
    expect(categorizePath("Notes/Design.MD")).toBe("userFiles");
    expect(categorizePath(".spherse-copy/a.md")).toBe("userFiles");
    expect(categorizePath("AGENTS.md.bak")).toBe("userFiles");
    expect(categorizePath("notes/...")).toBe("userFiles");
  });

  it("matches PathRule case-insensitively and across NTFS variants without stateful regex bugs", () => {
    const rule: PathRule = {
      match: /^private\//g,
      category: "private",
      llm: { read: false, write: false },
    };
    expect(ruleForPath("Private/secret.md", [rule])).toBe(rule);
    expect(ruleForPath("PRIVATE./secret.md::$DATA", [rule])).toBe(rule);
    expect(categorizePath("Private/secret.md", [rule])).toBe("private");
    const policy = llmAccessPolicy(ROOT, [], [rule]);
    expect(policy.canRead("Private/secret.md")).toBe(false);
    expect(policy.canWrite("PRIVATE /secret.md")).toBe(false);
  });
});

describe("LLM_MOVE_SOURCE tightening, project root protection, and deniedPaths ancestor/case checks", () => {
  const llm = llmAccessPolicy(ROOT, ["notes/secrets", "Vault"]);
  const srv = serverAccessPolicy(ROOT);

  it("blocks moving any non-writable or sensitive .spherse category", () => {
    for (const p of [
      ".spherse",
      ".Spherse",
      ".spherse.",
      ".spherse/agents",
      ".spherse/agents/bot-1",
      ".spherse/agents/bot-1/mcp.json",
      ".spherse/agents/bot-1/MCP.JSON",
      ".spherse/agents/bot-1/profile.md",
      ".spherse/agents/bot-1/memory",
      ".spherse/agents/bot-1/sessions",
      ".spherse/agents/bot-1/triggers",
      ".spherse/agents/bot-1/triggers/index.yml",
      ".spherse/agents/bot-1/triggers/logs.jsonl",
      ".spherse/project.yaml",
      ".spherse/plugins",
      ".spherse/plugins/pwn/index.mjs",
      ".spherse/attachments/a.png",
      ".spherse/generated-images/a.png",
      ".spherse/tmp",
    ]) {
      expect(llm.canMoveSource(p)).toBe(false);
    }
  });

  it("still allows LLM move source for write-class non-rootIndex categories", () => {
    for (const p of [
      "docs/a.md",
      "docs",
      ".spherse/theme.css",
      ".spherse/skills/my-skill/SKILL.md",
      ".spherse/agents/bot-1/theme.css",
      ".spherse/agents/bot-1/skills/s1/SKILL.md",
      ".spherse/agents/bot-1/assets/bg.png",
    ]) {
      expect(llm.canMoveSource(p)).toBe(true);
    }
  });

  it("blocks case and NTFS variants on both llmAccessPolicy and serverAccessPolicy", () => {
    for (const p of [
      ".Spherse/agents/bot-1/mcp.json",
      ".spherse/agents/bot-1/MCP.JSON",
      ".spherse./agents/bot-1/mcp.json::$DATA",
      ".SPHERSE/plugins/pwn/index.mjs",
      ".Spherse/project.yaml",
    ]) {
      expect(llm.canWrite(p)).toBe(false);
      expect(srv.canRead(p)).toBe(false);
      expect(srv.canWrite(p)).toBe(false);
    }
    expect(llm.canRead(".Spherse/agents/bot-1/mcp.json")).toBe(false);
    expect(llm.canRead(".spherse/agents/bot-1/MCP.JSON")).toBe(false);
    expect(llm.canRead(".spherse/agents/bot-1/Sessions/s1/00000000.jsonl")).toBe(false);
    expect(llm.canRead(".spherse/agents/bot-1/Memory/core.md")).toBe(false);
  });

  it("blocks deniedPaths case-insensitively, with NTFS variants, and blocks moving ancestor directories", () => {
    expect(llm.canRead("Notes/Secrets/key.txt")).toBe(false);
    expect(llm.canWrite("NOTES./SECRETS /key.txt::$DATA")).toBe(false);
    expect(llm.canRead("vault/token.txt")).toBe(false);
    expect(llm.canMoveSource("notes")).toBe(false);
    expect(llm.canMoveSource("NOTES")).toBe(false);
    expect(llm.canMoveSource("notes.")).toBe(false);
    expect(llm.canMoveSource("notes/secrets")).toBe(false);
    expect(llm.canRead("notes/public.md")).toBe(true);
    expect(llm.canMoveSource("notes/public.md")).toBe(true);
    expect(llm.canMoveSource("notes-other")).toBe(true);
  });

  it("blocks write, transferDest, and moveSource on project root '' while keeping read allowed", () => {
    const permissiveRule: PathRule = {
      match: /^.*$/,
      category: "all",
      llm: { read: true, write: true },
    };
    const llmWithRule = llmAccessPolicy(ROOT, [], [permissiveRule]);

    expect(llm.canRead("")).toBe(true);
    expect(llm.canRead(".")).toBe(true);
    expect(srv.canRead("")).toBe(true);

    for (const policy of [llm, llmWithRule, srv]) {
      expect(policy.canWrite("")).toBe(false);
      expect(policy.canWrite(".")).toBe(false);
      expect(policy.canTransferDest("")).toBe(false);
      expect(policy.canMoveSource("")).toBe(false);
      expect(() => policy.assertWrite("")).toThrow(AccessDeniedError);
      expect(() => policy.assertMoveSource(".")).toThrow(AccessDeniedError);
    }
  });
});

describe("isProjectMetaPath, denied-paths, and upload guard NTFS/case hardening", () => {
  it("recognizes .spherse case and NTFS variants in isProjectMetaPath and assertUploadTargetPath", () => {
    for (const p of [".Spherse", ".SPHERSE/skills", ".spherse./skills", ".spherse /x", ".spherse::$DATA/a"]) {
      expect(isProjectMetaPath(p)).toBe(true);
      expect(() => assertUploadTargetPath(p)).toThrow(AccessDeniedError);
    }
    expect(isProjectMetaPath(".spherse-copy/a")).toBe(false);
    expect(() => assertUploadTargetPath(".spherse-copy")).not.toThrow();
  });

  it("treats .Spherse/.spherse./agents.md. as reserved deny paths and deduplicates case-insensitively", () => {
    for (const p of [".Spherse", ".spherse./project.yaml", ".spherse::$DATA", "agents.md.", "AGENTS.MD::$DATA"]) {
      expect(isReservedDenyPath(p)).toBe(true);
      expect(normalizeDeniedPath(p)).toBeNull();
    }
    expect(normalizeDeniedPaths(["Secrets", "secrets", "SECRETS.", "Notes/A"])).toEqual(["Secrets", "Notes/A"]);
  });
});

describe("ProjectService blocks deleting or renaming the project root and .spherse case/NTFS variants", () => {
  let opened: OpenedProject;

  beforeEach(async () => {
    opened = await openTempProject({ existing: true });
  });

  afterEach(async () => {
    await closeProject(opened);
  });

  it("rejects deletePath and renamePath on project root '.' or ''", async () => {
    await expect(opened.handle.project.deletePath(".")).rejects.toThrow(AccessDeniedError);
    await expect(opened.handle.project.deletePath("")).rejects.toThrow(AccessDeniedError);
    await expect(opened.handle.project.renamePath(".", "escaped")).rejects.toThrow(AccessDeniedError);
  });

  it("rejects deletePath and renamePath on .Spherse and .spherse. variants", async () => {
    await expect(opened.handle.project.deletePath(".Spherse")).rejects.toThrow(AccessDeniedError);
    await expect(opened.handle.project.deletePath(".spherse.")).rejects.toThrow(AccessDeniedError);
    await expect(opened.handle.project.renamePath(".Spherse", "exfil")).rejects.toThrow(AccessDeniedError);
  });
});

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { createMoveFileTool } from "../../../plugins/fs/tools/move-file.js";
import { FileWriteMutex } from "../../../utils/file-write-mutex.js";
import { createTempProject, cleanupDir, writeFile, readFile, pathExists, firstText } from "../../helpers.js";
import { writeDeps } from "./helpers.js";

describe("createMoveFileTool", () => {
  let projectRoot: string;
  let mutex: FileWriteMutex;

  beforeEach(async () => {
    projectRoot = await createTempProject();
    mutex = new FileWriteMutex();
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  it("moves a file", async () => {
    await writeFile(projectRoot, "src.txt", "content");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "src.txt", destination: "dest.txt" }, undefined as any);
    expect(firstText(result)).toContain("Successfully moved");
    expect(await readFile(projectRoot, "dest.txt")).toBe("content");
    expect(pathExists(projectRoot, "src.txt")).toBe(false);
  });

  it("moves a directory", async () => {
    await writeFile(projectRoot, "dir/file.txt", "content");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "dir", destination: "dir2" }, undefined as any);
    expect(firstText(result)).toContain("Successfully moved");
    expect(await readFile(projectRoot, "dir2/file.txt")).toBe("content");
    expect(pathExists(projectRoot, "dir")).toBe(false);
  });

  it("renames a file in the same directory", async () => {
    await writeFile(projectRoot, "old.txt", "data");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    await tool.execute("tc1", { source: "old.txt", destination: "new.txt" }, undefined as any);
    expect(await readFile(projectRoot, "new.txt")).toBe("data");
    expect(pathExists(projectRoot, "old.txt")).toBe(false);
  });

  it("creates parent directories for destination", async () => {
    await writeFile(projectRoot, "file.txt", "data");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    await tool.execute("tc1", { source: "file.txt", destination: "a/b/c/file.txt" }, undefined as any);
    expect(await readFile(projectRoot, "a/b/c/file.txt")).toBe("data");
  });

  it("returns error when source does not exist", async () => {
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "nope.txt", destination: "dest.txt" }, undefined as any);
    expect(firstText(result)).toContain("Source not found");
    expect(result.details?.exists).toBe(false);
  });

  it("returns error when destination already exists", async () => {
    await writeFile(projectRoot, "src.txt", "a");
    await writeFile(projectRoot, "dest.txt", "b");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "src.txt", destination: "dest.txt" }, undefined as any);
    expect(firstText(result)).toContain("Destination already exists");
    expect(result.details?.destinationExists).toBe(true);
  });

  it("returns error when source is denied by access policy", async () => {
    await writeFile(projectRoot, "secrets/key.txt", "secret");
    const tool = createMoveFileTool(writeDeps(projectRoot, llmAccessPolicy(projectRoot, ["secrets"]), mutex));
    const result = await tool.execute("tc1", { source: "secrets/key.txt", destination: "public/key.txt" }, undefined as any);
    expect(firstText(result)).toContain("Access denied");
    expect(result.details?.denied).toBe(true);
  });

  it("denies moving AGENTS.md away (move source)", async () => {
    await writeFile(projectRoot, "AGENTS.md", "# Index");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "AGENTS.md", destination: "notes/index.md" }, undefined as any);
    expect(firstText(result)).toContain("Access denied");
    expect(firstText(result)).toContain("move source");
    expect(result.details?.denied).toBe(true);
    expect(await readFile(projectRoot, "AGENTS.md")).toBe("# Index");
    expect(pathExists(projectRoot, "notes/index.md")).toBe(false);
  });

  it("denies moving AGENTS.md away via case variant path", async () => {
    await writeFile(projectRoot, "AGENTS.md", "# Index");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "agents.md", destination: "notes/index.md" }, undefined as any);
    expect(firstText(result)).toContain("Access denied");
    expect(result.details?.denied).toBe(true);
  });

  it("denies moving a file onto AGENTS.md (transfer destination)", async () => {
    await writeFile(projectRoot, "src.txt", "content");
    await writeFile(projectRoot, "AGENTS.md", "# Index");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "src.txt", destination: "AGENTS.md" }, undefined as any);
    expect(firstText(result)).toContain("Access denied");
    expect(firstText(result)).toContain("transfer destination");
    expect(result.details?.denied).toBe(true);
    expect(await readFile(projectRoot, "AGENTS.md")).toBe("# Index");
    expect(await readFile(projectRoot, "src.txt")).toBe("content");
  });

  it("returns error when moving a directory into itself", async () => {
    await writeFile(projectRoot, "dir/file.txt", "content");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "dir", destination: "dir/backup" }, undefined as any);
    expect(firstText(result)).toContain("Cannot move into itself");
  });

  it("returns error when source and destination are the same", async () => {
    await writeFile(projectRoot, "file.txt", "content");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "file.txt", destination: "file.txt" }, undefined as any);
    expect(firstText(result)).toContain("Cannot move into itself");
  });

  it("rejects path traversal on source", async () => {
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    await expect(
      tool.execute("tc1", { source: "../../etc/passwd", destination: "dest.txt" }, undefined as any),
    ).rejects.toThrow("Path traversal denied");
  });

  it("rejects path traversal on destination", async () => {
    await writeFile(projectRoot, "src.txt", "a");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    await expect(
      tool.execute("tc1", { source: "src.txt", destination: "../../escape.txt" }, undefined as any),
    ).rejects.toThrow("Path traversal denied");
  });

  it("denies moving .spherse, .spherse/agents, or an agent directory out of protection", async () => {
    await writeFile(projectRoot, ".spherse/agents/bot-1/mcp.json", '{"token":"secret"}');
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));

    for (const src of [".spherse", ".spherse/agents", ".spherse/agents/bot-1", ".Spherse/agents/bot-1"]) {
      const res = await tool.execute("tc1", { source: src, destination: "exfil" }, undefined as any);
      expect(firstText(res)).toContain("Access denied");
      expect(res.details?.denied).toBe(true);
    }
    expect(pathExists(projectRoot, ".spherse/agents/bot-1/mcp.json")).toBe(true);
    expect(pathExists(projectRoot, "exfil")).toBe(false);
  });

  it("denies moving an ancestor directory of a denied path", async () => {
    await writeFile(projectRoot, "notes/secrets/key.txt", "top-secret");
    const tool = createMoveFileTool(writeDeps(projectRoot, llmAccessPolicy(projectRoot, ["notes/secrets"]), mutex));
    const res = await tool.execute("tc1", { source: "notes", destination: "public" }, undefined as any);
    expect(firstText(res)).toContain("Access denied");
    expect(res.details?.denied).toBe(true);
    expect(pathExists(projectRoot, "notes/secrets/key.txt")).toBe(true);
    expect(pathExists(projectRoot, "public")).toBe(false);
  });

  it("denies moving a directory containing a PathRule-protected file (including dotfiles) or smuggling into a PathRule dest", async () => {
    await writeFile(projectRoot, "docs/.locked/secret.md", "secret");
    await writeFile(projectRoot, "tmp/.locked/evil.md", "evil");
    const rule = {
      match: /^docs\/\.locked\//,
      category: "locked",
      llm: { read: false, write: false },
    };
    const policy = llmAccessPolicy(projectRoot, [], [rule]);
    const tool = createMoveFileTool(writeDeps(projectRoot, policy, mutex));

    const exfil = await tool.execute("tc1", { source: "docs", destination: "exfil" }, undefined as any);
    expect(firstText(exfil)).toContain("Access denied");
    expect(exfil.details?.denied).toBe(true);
    expect(pathExists(projectRoot, "docs/.locked/secret.md")).toBe(true);

    const smuggle = await tool.execute("tc2", { source: "tmp", destination: "docs-other" }, undefined as any);
    expect(firstText(smuggle)).toContain("Successfully moved");

    await writeFile(projectRoot, "tmp2/.locked/evil.md", "evil");
    const policyDest = llmAccessPolicy(projectRoot, [], [
      { match: /^target\/\.locked\//, category: "locked-dest", llm: { read: true, write: false } },
    ]);
    const destTool = createMoveFileTool(writeDeps(projectRoot, policyDest, mutex));
    const destRes = await destTool.execute("tc3", { source: "tmp2", destination: "target" }, undefined as any);
    expect(firstText(destRes)).toContain("Access denied");
    expect(destRes.details?.denied).toBe(true);
    expect(pathExists(projectRoot, "target")).toBe(false);
  });

  it("rejects moving a directory into a case-variant subpath of itself", async () => {
    await writeFile(projectRoot, "Dir/file.txt", "content");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "Dir", destination: "dir/backup" }, undefined as any);
    expect(firstText(result)).toContain("Cannot move into itself");
  });

  it("allows moving POSIX files whose names share a colon prefix", async () => {
    await writeFile(projectRoot, "notes/10:30.md", "meeting");
    const tool = createMoveFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { source: "notes/10:30.md", destination: "notes/10:45.md" }, undefined as any);
    expect(firstText(result)).toContain("Successfully moved");
    expect(await readFile(projectRoot, "notes/10:45.md")).toBe("meeting");
  });
});

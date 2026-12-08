import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "node:path";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { createWriteFileTool } from "../../../plugins/fs/tools/write-file.js";
import { FileWriteMutex } from "../../../utils/file-write-mutex.js";
import { createTempProject, cleanupDir, readFile, pathExists, writeFile } from "../../helpers.js";
import { writeDeps } from "./helpers.js";

describe("createWriteFileTool", () => {
  let projectRoot: string;
  let mutex: FileWriteMutex;

  beforeEach(async () => {
    projectRoot = await createTempProject();
    mutex = new FileWriteMutex();
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  it("writes a new file", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { path: "out.txt", content: "hello" }, undefined as any);
    expect(result.content[0].text).toContain("Successfully wrote");
    expect(result.details).toEqual({ path: "out.txt", size: 5 });
    const content = await readFile(projectRoot, "out.txt");
    expect(content).toBe("hello");
  });

  it("creates the root AGENTS.md", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { path: "AGENTS.md", content: "# Index" }, undefined as any);
    expect(result.content[0].text).toContain("Successfully wrote");
    expect(await readFile(projectRoot, "AGENTS.md")).toBe("# Index");
  });

  it("overwrites an existing AGENTS.md", async () => {
    await writeFile(projectRoot, "AGENTS.md", "old");
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { path: "AGENTS.md", content: "new" }, undefined as any);
    expect(result.content[0].text).toContain("Successfully wrote");
    expect(await readFile(projectRoot, "AGENTS.md")).toBe("new");
  });

  it("writes AGENTS.md via case variant path (case-insensitive rootIndex)", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { path: "agents.md", content: "x" }, undefined as any);
    expect(result.content[0].text).toContain("Successfully wrote");
  });

  it("overwrites an existing file", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    await tool.execute("tc1", { path: "out.txt", content: "old" }, undefined as any);
    await tool.execute("tc1", { path: "out.txt", content: "new" }, undefined as any);
    const content = await readFile(projectRoot, "out.txt");
    expect(content).toBe("new");
  });

  it("creates parent directories by default", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    await tool.execute("tc1", { path: "a/b/c/deep.txt", content: "deep" }, undefined as any);
    expect(await readFile(projectRoot, "a/b/c/deep.txt")).toBe("deep");
  });

  it("skips directory creation when createDirs is false", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    await expect(
      tool.execute("tc1", { path: "no/such/dir/file.txt", content: "x", createDirs: false }, undefined as any),
    ).rejects.toThrow();
  });

  it("rejects path traversal", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    await expect(
      tool.execute("tc1", { path: "../../escape.txt", content: "nope" }, undefined as any),
    ).rejects.toThrow("Path traversal denied");
  });

  it("writes valid JSON to a .json file", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { path: "data.json", content: '{"a":1}' }, undefined as any);
    expect(result.content[0].text).toContain("Successfully wrote");
    expect(await readFile(projectRoot, "data.json")).toBe('{"a":1}');
  });

  it("rejects invalid JSON and does not write the file", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { path: "bad.json", content: '{"a":1,}' }, undefined as any);
    expect(result.content[0].text).toContain("Invalid JSON");
    expect(result.details).toEqual({ path: "bad.json", jsonError: true });
    expect(pathExists(projectRoot, "bad.json")).toBe(false);
  });

  it("rejects invalid JSON without creating parent directories", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { path: "sub/dir/bad.json", content: "{bad}" }, undefined as any);
    expect(result.details).toEqual({ path: "sub/dir/bad.json", jsonError: true });
    expect(pathExists(projectRoot, "sub")).toBe(false);
  });

  it("allows empty content to a .json file", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { path: "empty.json", content: "" }, undefined as any);
    expect(result.content[0].text).toContain("Successfully wrote");
    expect(await readFile(projectRoot, "empty.json")).toBe("");
  });

  it("does not validate non-json files", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { path: "notes.txt", content: "not json {" }, undefined as any);
    expect(result.content[0].text).toContain("Successfully wrote");
    expect(await readFile(projectRoot, "notes.txt")).toBe("not json {");
  });

  it("writes a file given as an absolute path inside the project", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    const result = await tool.execute("tc1", { path: path.join(projectRoot, "out/notes.txt"), content: "hello" }, undefined as any);
    expect(result.content[0].text).toContain("Successfully wrote");
    expect(await readFile(projectRoot, "out/notes.txt")).toBe("hello");
  });

  it("creates parent directories for backslash-separated paths", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    await tool.execute("tc1", { path: "a\\b\\c.txt", content: "x" }, undefined as any);
    expect(await readFile(projectRoot, "a/b/c.txt")).toBe("x");
  });

  it("shares one lock key between the backslash and forward-slash spellings", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    let release!: () => void;
    const holding = mutex.run("notes/a.txt", () => new Promise<void>((resolve) => (release = resolve)));
    let settled = false;
    const pending = tool
      .execute("tc1", { path: "notes\\a.txt", content: "hi" }, undefined as any)
      .then((result) => {
        settled = true;
        return result;
      });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(settled).toBe(false);
    expect(pathExists(projectRoot, "notes")).toBe(false);

    release();
    await holding;
    const result = await pending;
    expect(result.content[0].text).toContain("Successfully wrote");
    expect(await readFile(projectRoot, "notes/a.txt")).toBe("hi");
  });

  it("denies writing plugin manifests and other agents' mcp.json given as absolute in-root paths", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));

    for (const rel of [".spherse/plugins/evil/manifest.json", ".spherse/agents/other/mcp.json"]) {
      const result = await tool.execute("tc1", { path: path.join(projectRoot, rel), content: "{}" }, undefined as any);
      expect(result.details).toMatchObject({ denied: true });
      expect(result.content[0].text).toContain("Access denied");
    }

    expect(pathExists(projectRoot, ".spherse")).toBe(false);
  });

  it("allows writing CHANGELOG.md as a normal user file and denies meta paths spelled with backslashes", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));

    const changelog = await tool.execute("tc1", { path: "CHANGELOG.md", content: "# Changelog\n" }, undefined as any);
    expect(changelog.details).not.toMatchObject({ denied: true });
    expect(await readFile(projectRoot, "CHANGELOG.md")).toBe("# Changelog\n");

    const config = await tool.execute("tc2", { path: ".spherse/project.yaml", content: "forged" }, undefined as any);
    expect(config.details).toMatchObject({ denied: true });

    const mcp = await tool.execute("tc3", { path: ".spherse\\agents\\other\\mcp.json", content: "{}" }, undefined as any);
    expect(mcp.details).toMatchObject({ denied: true });
    expect(pathExists(projectRoot, ".spherse")).toBe(false);
  });

  it("denies a denied path given as an absolute in-root path and writes nothing", async () => {
    await writeFile(projectRoot, "secrets/key.md", "old");
    const tool = createWriteFileTool(writeDeps(projectRoot, llmAccessPolicy(projectRoot, ["secrets"]), mutex));

    const result = await tool.execute("tc1", { path: path.join(projectRoot, "secrets/key.md"), content: "new" }, undefined as any);

    expect(result.details).toMatchObject({ denied: true });
    expect(result.content[0].text).toContain('blocked by denied path "secrets"');
    expect(await readFile(projectRoot, "secrets/key.md")).toBe("old");
  });

  it("rejects an absolute path outside the root", async () => {
    const tool = createWriteFileTool(writeDeps(projectRoot, undefined, mutex));
    await expect(
      tool.execute("tc1", { path: "/tmp/escape.txt", content: "nope" }, undefined as any),
    ).rejects.toThrow("Path traversal denied");
  });
});

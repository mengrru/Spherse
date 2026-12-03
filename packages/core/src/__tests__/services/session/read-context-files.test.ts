import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { llmAccessPolicy } from "../../../services/access/access-policy.js";
import { readContextFiles } from "../../../services/session/read-context-files.js";
import { NodeFsPort } from "../../../node/node-fs-port.js";
import { createTempProject, cleanupDir, writeFile } from "../../helpers.js";

describe("readContextFiles", () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await createTempProject();
  });

  afterEach(async () => {
    await cleanupDir(projectRoot);
  });

  it("returns empty array when context is empty", async () => {
    const result = await readContextFiles(projectRoot, new NodeFsPort(projectRoot), []);
    expect(result).toEqual([]);
  });

  it("returns empty array when context is undefined", async () => {
    const result = await readContextFiles(projectRoot, new NodeFsPort(projectRoot), undefined);
    expect(result).toEqual([]);
  });

  it("injects single context file", async () => {
    await writeFile(projectRoot, "world/magic.md", "Magic system content");
    const result = await readContextFiles(projectRoot, new NodeFsPort(projectRoot), ["world/magic.md"]);
    expect(result).toHaveLength(1);
    expect(result[0].path).toBe("world/magic.md");
    expect(result[0].content).toBe("Magic system content");
  });

  it("injects multiple context files", async () => {
    await writeFile(projectRoot, "world/magic.md", "Magic content");
    await writeFile(projectRoot, "world/factions.md", "Factions content");
    const result = await readContextFiles(projectRoot, new NodeFsPort(projectRoot), [
      "world/magic.md",
      "world/factions.md",
    ]);
    expect(result).toHaveLength(2);
    expect(result[0].path).toBe("world/magic.md");
    expect(result[0].content).toBe("Magic content");
    expect(result[1].path).toBe("world/factions.md");
    expect(result[1].content).toBe("Factions content");
  });

  it("skips non-existent files", async () => {
    await writeFile(projectRoot, "world/exists.md", "Exists");
    const result = await readContextFiles(projectRoot, new NodeFsPort(projectRoot), [
      "world/exists.md",
      "world/missing.md",
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].path).toBe("world/exists.md");
    expect(result[0].content).toBe("Exists");
  });

  it("returns empty array when all files are missing", async () => {
    const result = await readContextFiles(projectRoot, new NodeFsPort(projectRoot), [
      "nope.md",
      "also-nope.md",
    ]);
    expect(result).toEqual([]);
  });

  it("skips path traversal attempts", async () => {
    const result = await readContextFiles(projectRoot, new NodeFsPort(projectRoot), [
      "../../../etc/passwd",
    ]);
    expect(result).toEqual([]);
  });

  it("reads through a lazily resolved access policy provider", async () => {
    await writeFile(projectRoot, "notes/a.md", "A");
    await writeFile(projectRoot, "secrets/b.md", "B");
    let provided = 0;
    const policy = () => {
      provided += 1;
      return llmAccessPolicy(projectRoot, ["secrets"]);
    };

    const result = await readContextFiles(projectRoot, new NodeFsPort(projectRoot), ["notes/a.md", "secrets/b.md"], policy);

    expect(result).toEqual([{ path: "notes/a.md", content: "A" }]);
    expect(provided).toBe(2);
  });

  it("reads through a policy object that denies the file", async () => {
    await writeFile(projectRoot, "secrets/key.md", "secret context");
    const policy = llmAccessPolicy(projectRoot, ["secrets"]);

    const result = await readContextFiles(projectRoot, new NodeFsPort(projectRoot), ["secrets/key.md"], () => policy);

    expect(result).toEqual([]);
  });

  it("skips blocked context files", async () => {
    await writeFile(projectRoot, "secrets/key.md", "secret context");
    const policy = () => llmAccessPolicy(projectRoot, ["secrets"]);

    const result = await readContextFiles(projectRoot, new NodeFsPort(projectRoot), ["secrets/key.md"], policy);

    expect(result).toEqual([]);
  });
});

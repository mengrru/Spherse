import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createAppendChangelogTool } from "../../../plugins/changelog/tools/append-changelog.js";
import { closeProject, openTempProject, readFile, type OpenedProject } from "../../helpers.js";

describe("createAppendChangelogTool", () => {
  let opened: OpenedProject;

  beforeEach(async () => {
    opened = await openTempProject({ projectName: "TestProject" });
  });

  afterEach(async () => {
    await closeProject(opened);
  });

  function makeTool(): ReturnType<typeof createAppendChangelogTool> {
    return createAppendChangelogTool((entry) => opened.handle.project.appendChangelog(entry));
  }

  it("appends an entry to CHANGELOG.md", async () => {
    const tool = makeTool();
    const result = await tool.execute(
      "tc1",
      { agent: "writer", action: "create", target: "chapter1.md", description: "Created chapter 1" },
      undefined,
    );
    expect(result.content[0].text).toContain("Changelog entry appended");
    expect(result.details?.agent).toBe("writer");
    const content = await readFile(opened.root, "CHANGELOG.md");
    expect(content).toContain("writer / create / `chapter1.md`");
    expect(content).toContain("Created chapter 1");
  });

  it("appends multiple entries in order", async () => {
    const tool = makeTool();
    await tool.execute(
      "tc1",
      { agent: "a", action: "create", target: "x", description: "first" },
      undefined,
    );
    await tool.execute(
      "tc1",
      { agent: "b", action: "update", target: "y", description: "second" },
      undefined,
    );
    const content = await readFile(opened.root, "CHANGELOG.md");
    const firstIdx = content.indexOf("first");
    const secondIdx = content.indexOf("second");
    expect(firstIdx).toBeLessThan(secondIdx);
  });
});

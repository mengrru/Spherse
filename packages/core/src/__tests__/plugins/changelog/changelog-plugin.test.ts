import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { changelogPlugin } from "../../../plugins/changelog/index.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";
import { toolNames } from "../../host/plugins-helpers.js";
import { collectTools, fakeScope, toolByName } from "../helpers.js";

const PROFILE = `---
name: Writer
tools:
  - append_changelog
---

You write.`;

describe("changelogPlugin", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  const boot = async () => {
    opened = await openTempProject({ existing: true, plugins: [changelogPlugin] });
    const profile = await opened.handle.agents.create("writer", PROFILE);
    return { handle: opened.handle, root: opened.root, profile };
  };

  it("contributes append_changelog through agent/tools and mounts it in a session", async () => {
    const { handle, profile } = await boot();
    const tools = await collectTools(handle, fakeScope(profile));
    const sessionId = await handle.sessions.createSession(profile.id);

    expect(tools.map((tool) => tool.name)).toEqual(["append_changelog"]);
    expect(toolNames(handle.sessions.getTurnContext(sessionId).tools)).toEqual(["append_changelog"]);
  });

  it("appends through the project changelog facade", async () => {
    const { handle, root, profile } = await boot();
    const tools = await collectTools(handle, fakeScope(profile));

    const result = await toolByName(tools, "append_changelog").execute(
      "tc-1",
      { agent: "writer", action: "create", target: "chapter1.md", description: "Created chapter 1" },
      undefined,
    );

    expect(result.content[0].text).toContain("Changelog entry appended");
    const content = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf-8");
    expect(content).toContain("writer / create / `chapter1.md` — Created chapter 1");
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { projectConfigPlugin } from "../../../plugins/project-config/index.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";
import { toolNames } from "../../host/plugins-helpers.js";
import { collectTools, fakeScope, toolByName } from "../helpers.js";

const PROFILE = `---
name: Configurer
tools:
  - manage_project_config
---

You configure.`;

describe("projectConfigPlugin", () => {
  let opened: OpenedProject | undefined;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined;
  });

  const boot = async () => {
    opened = await openTempProject({ existing: true, plugins: [projectConfigPlugin] });
    const profile = await opened.handle.agents.create("configurer", PROFILE);
    return { handle: opened.handle, profile };
  };

  it("contributes manage_project_config through agent/tools and mounts it in a session", async () => {
    const { handle, profile } = await boot();
    const tools = await collectTools(handle, fakeScope(profile));
    const sessionId = await handle.sessions.createSession(profile.id);

    expect(tools.map((tool) => tool.name)).toEqual(["manage_project_config"]);
    expect(toolNames(handle.sessions.getTurnContext(sessionId).tools)).toEqual(["manage_project_config"]);
  });

  it("reads and updates the welcome page and side panel through the project settings facade", async () => {
    const { handle, profile } = await boot();
    const tool = toolByName(await collectTools(handle, fakeScope(profile)), "manage_project_config");

    const read = await tool.execute("tc-1", { action: "read" }, undefined);
    expect(read.details).toMatchObject({
      cardType: "manage_project_config",
      action: "read",
      welcomePagePath: null,
      sidePanelPath: null,
    });

    const update = await tool.execute("tc-2", { action: "update_welcome_page", welcome_page_path: "index.html" }, undefined);
    expect(update.details).toMatchObject({ action: "update_welcome_page", welcomePagePath: "index.html" });
    expect(handle.project.getWelcomePageSettings()).toEqual({ path: "index.html" });

    const updateSidePanel = await tool.execute(
      "tc-3",
      { action: "update_side_panel", side_panel_path: "panel/index.html" },
      undefined,
    );
    expect(updateSidePanel.details).toMatchObject({ action: "update_side_panel", sidePanelPath: "panel/index.html" });
    expect(handle.project.getSidePanelSettings()).toEqual({ path: "panel/index.html" });

    const addFloating = await tool.execute(
      "tc-4",
      { action: "add_floating_panel", floating_panel_path: "widgets/clock.html", floating_panel_name: "Clock" },
      undefined,
    );
    expect(addFloating.details).toMatchObject({
      action: "add_floating_panel",
      floatingPanel: { path: "widgets/clock.html", name: "Clock" },
    });
    expect(handle.project.getFloatingPanelSettings().panels).toHaveLength(1);
  });
});

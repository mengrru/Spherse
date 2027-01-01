import YAML from "yaml";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createManageProjectConfigTool } from "../../../plugins/project-config/tools/manage-project-config.js";
import { closeProject, openTempProject, readFile, type OpenedProject, firstText } from "../../helpers.js";

describe("createManageProjectConfigTool", () => {
  let opened: OpenedProject;

  beforeEach(async () => {
    opened = await openTempProject({ projectName: "TestProject" });
  });

  afterEach(async () => {
    await closeProject(opened);
  });

  function makeTool() {
    return createManageProjectConfigTool(opened.handle.project);
  }

  it("reads settings with name, null welcomePage, null sidePanel, and empty floatingPanels by default", async () => {
    const result = await makeTool().execute("tc", { action: "read" }, undefined);
    expect(result.details.error).toBeUndefined();
    expect(JSON.parse(firstText(result))).toEqual({
      name: "TestProject",
      welcomePage: { path: null },
      sidePanel: { path: null },
      floatingPanels: [],
    });
    expect(result.details.name).toBe("TestProject");
    expect(result.details.welcomePagePath).toBeNull();
    expect(result.details.sidePanelPath).toBeNull();
    expect(result.details.floatingPanels).toEqual([]);
  });

  it("updates the project name, persists to project.yaml, and emits project/updated", async () => {
    const events: Array<{ projectId: string; name: string }> = [];
    opened.handle.ctx.on("project/updated", (payload) => {
      events.push(payload);
    });

    const result = await makeTool().execute(
      "tc-name",
      { action: "update_name", name: "  🚀 新空间名称  " },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(result.details.name).toBe("🚀 新空间名称");
    expect(firstText(result)).toContain('Project name updated to "🚀 新空间名称".');
    expect(events).toEqual([{ projectId: opened.handle.project.projectId, name: "🚀 新空间名称" }]);

    const raw = YAML.parse(await readFile(opened.root, ".spherse/project.yaml"));
    expect(raw.name).toBe("🚀 新空间名称");

    const readBack = await makeTool().execute("tc-read", { action: "read" }, undefined);
    expect(readBack.details.name).toBe("🚀 新空间名称");
    expect(JSON.parse(firstText(readBack)).name).toBe("🚀 新空间名称");
  });

  it("validates name parameter on update_name", async () => {
    const missing = await makeTool().execute("tc", { action: "update_name" }, undefined);
    expect(missing.details.error).toBe(true);
    expect(firstText(missing)).toContain("name");

    const empty = await makeTool().execute("tc", { action: "update_name", name: "   " }, undefined);
    expect(empty.details.error).toBe(true);

    const ctrl = await makeTool().execute("tc", { action: "update_name", name: "Bad\nName" }, undefined);
    expect(ctrl.details.error).toBe(true);

    const tooLong = await makeTool().execute(
      "tc",
      { action: "update_name", name: "a".repeat(65) },
      undefined,
    );
    expect(tooLong.details.error).toBe(true);
  });

  it("sets the welcome page to a valid user file path", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "update_welcome_page", welcome_page_path: "./pages/home.html" },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(result.details.welcomePagePath).toBe("pages/home.html");

    const raw = YAML.parse(await readFile(opened.root, ".spherse/project.yaml"));
    expect(raw.welcomePage).toEqual({ path: "pages/home.html" });

    const readBack = await makeTool().execute("tc", { action: "read" }, undefined);
    expect(readBack.details.welcomePagePath).toBe("pages/home.html");
  });

  it("accepts image extensions for welcome page", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "update_welcome_page", welcome_page_path: "assets/cover.png" },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(result.details.welcomePagePath).toBe("assets/cover.png");
  });

  it("clears the welcome page with null", async () => {
    await makeTool().execute(
      "tc",
      { action: "update_welcome_page", welcome_page_path: "index.html" },
      undefined,
    );
    const result = await makeTool().execute(
      "tc",
      { action: "update_welcome_page", welcome_page_path: null },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(result.details.welcomePagePath).toBeNull();

    const raw = YAML.parse(await readFile(opened.root, ".spherse/project.yaml"));
    expect(raw.welcomePage).toBeUndefined();
  });

  it("requires welcome_page_path for update_welcome_page", async () => {
    const result = await makeTool().execute("tc", { action: "update_welcome_page" }, undefined);
    expect(result.details.error).toBe(true);
    expect(firstText(result)).toContain("welcome_page_path");
  });

  it.each([
    [".spherse/project.yaml", "meta files are not user files"],
    [".SPHERSE/home.html", "meta dir case variant"],
    ["../outside.html", "escaping the project root"],
    ["/abs/path.html", "absolute paths"],
    ["C:/home.html", "windows drive path"],
    ["./C:home.html", "dot-prefixed windows drive path"],
    ["notes/plan.md", "unsupported extensions"],
    ["", "empty paths"],
  ])("rejects an invalid welcome page path (%s — %s)", async (badPath) => {
    const result = await makeTool().execute(
      "tc",
      { action: "update_welcome_page", welcome_page_path: badPath },
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(firstText(result)).toContain("Invalid welcome page path");
    const settings = await makeTool().execute("tc", { action: "read" }, undefined);
    expect(settings.details.welcomePagePath).toBeNull();
  });

  it("sets and reads the side panel path", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "update_side_panel", side_panel_path: "./panel/index.htm" },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(result.details.sidePanelPath).toBe("panel/index.htm");
    expect(firstText(result)).toContain('Side panel set to "panel/index.htm".');

    const raw = YAML.parse(await readFile(opened.root, ".spherse/project.yaml"));
    expect(raw.sidePanel).toEqual({ path: "panel/index.htm" });

    const readBack = await makeTool().execute("tc", { action: "read" }, undefined);
    expect(readBack.details.sidePanelPath).toBe("panel/index.htm");
    expect(JSON.parse(firstText(readBack))).toEqual({
      name: "TestProject",
      welcomePage: { path: null },
      sidePanel: { path: "panel/index.htm" },
      floatingPanels: [],
    });
  });

  it("clears the side panel with null", async () => {
    await makeTool().execute(
      "tc",
      { action: "update_side_panel", side_panel_path: "panel.html" },
      undefined,
    );
    const result = await makeTool().execute(
      "tc",
      { action: "update_side_panel", side_panel_path: null },
      undefined,
    );
    expect(result.details.error).toBeUndefined();
    expect(result.details.sidePanelPath).toBeNull();
    expect(firstText(result)).toContain("Side panel setting cleared.");

    const raw = YAML.parse(await readFile(opened.root, ".spherse/project.yaml"));
    expect(raw.sidePanel).toBeUndefined();
  });

  it("requires side_panel_path for update_side_panel", async () => {
    const result = await makeTool().execute("tc", { action: "update_side_panel" }, undefined);
    expect(result.details.error).toBe(true);
    expect(firstText(result)).toContain("side_panel_path");
  });

  it.each([
    [".spherse/panel.html", "meta files are not user files"],
    [".SPHERSE/panel.html", "meta dir case variant"],
    ["../outside.html", "escaping the project root"],
    ["/abs/panel.html", "absolute paths"],
    ["C:\\panel.html", "windows drive path"],
    ["assets/cover.png", "images are not supported for side panel"],
    ["notes/plan.md", "unsupported extensions"],
    ["", "empty paths"],
  ])("rejects an invalid side panel path (%s — %s)", async (badPath) => {
    const result = await makeTool().execute(
      "tc",
      { action: "update_side_panel", side_panel_path: badPath },
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(firstText(result)).toContain("Invalid side panel path");
    const settings = await makeTool().execute("tc", { action: "read" }, undefined);
    expect(settings.details.sidePanelPath).toBeNull();
  });

  it("keeps the rest of project.yaml intact when updating welcomePage and sidePanel", async () => {
    await makeTool().execute(
      "tc",
      { action: "update_welcome_page", welcome_page_path: "index.html" },
      undefined,
    );
    await makeTool().execute(
      "tc",
      { action: "update_side_panel", side_panel_path: "panel/nav.html" },
      undefined,
    );
    const raw = YAML.parse(await readFile(opened.root, ".spherse/project.yaml"));
    expect(raw.id).toBeDefined();
    expect(raw.name).toBe("TestProject");
    expect(raw.created).toBeTypeOf("number");
    expect(raw.welcomePage).toEqual({ path: "index.html" });
    expect(raw.sidePanel).toEqual({ path: "panel/nav.html" });
  });

  it("adds, updates, reads, and removes floating panels", async () => {
    const tool = makeTool();
    const added = await tool.execute(
      "tc-add",
      {
        action: "add_floating_panel",
        floating_panel_path: "./widgets/hud.html",
        floating_panel_name: "HUD",
        floating_panel_default_size: { width: 220, height: 140 },
        floating_panel_default_position: { anchor: "top-right", offsetX: 16, offsetY: 24 },
      },
      undefined,
    );
    expect(added.details.error).toBeUndefined();
    expect(added.details.floatingPanel).toMatchObject({
      path: "widgets/hud.html",
      name: "HUD",
      defaultSize: { width: 220, height: 140 },
      defaultPosition: { anchor: "top-right", offsetX: 16, offsetY: 24 },
    });
    const id = added.details.floatingPanel!.id;

    const readBack = await tool.execute("tc-read", { action: "read" }, undefined);
    expect(readBack.details.floatingPanels).toEqual([
      {
        id,
        path: "widgets/hud.html",
        name: "HUD",
        defaultSize: { width: 220, height: 140 },
        defaultPosition: { anchor: "top-right", offsetX: 16, offsetY: 24 },
      },
    ]);

    const updated = await tool.execute(
      "tc-upd",
      {
        action: "update_floating_panel",
        floating_panel_id: id,
        floating_panel_hidden: true,
        floating_panel_name: null,
        floating_panel_default_size: null,
        floating_panel_default_position: null,
      },
      undefined,
    );
    expect(updated.details.error).toBeUndefined();
    expect(updated.details.floatingPanel).toEqual({
      id,
      path: "widgets/hud.html",
      hidden: true,
    });

    const removed = await tool.execute(
      "tc-rm",
      { action: "remove_floating_panel", floating_panel_id: id },
      undefined,
    );
    expect(removed.details.error).toBeUndefined();
    expect(removed.details.floatingPanels).toEqual([]);
  });

  it("validates floating panel tool parameters and errors", async () => {
    const tool = makeTool();
    expect((await tool.execute("tc", { action: "add_floating_panel" }, undefined)).details.error).toBe(true);
    expect(
      (await tool.execute("tc", { action: "add_floating_panel", floating_panel_path: "img.png" }, undefined)).details
        .error,
    ).toBe(true);
    expect((await tool.execute("tc", { action: "update_floating_panel" }, undefined)).details.error).toBe(true);
    expect(
      (await tool.execute("tc", { action: "update_floating_panel", floating_panel_id: "nope", floating_panel_hidden: true }, undefined))
        .details.error,
    ).toBe(true);
    expect((await tool.execute("tc", { action: "remove_floating_panel" }, undefined)).details.error).toBe(true);
    expect(
      (await tool.execute("tc", { action: "remove_floating_panel", floating_panel_id: "nope" }, undefined)).details
        .error,
    ).toBe(true);
  });

  it("returns an error for unknown action", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "unknown_action" } as unknown as Parameters<ReturnType<typeof makeTool>["execute"]>[1],
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(firstText(result)).toContain("Unknown action");
  });
});

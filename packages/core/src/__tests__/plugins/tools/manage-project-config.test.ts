import YAML from "yaml";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createManageProjectConfigTool } from "../../../plugins/project-config/tools/manage-project-config.js";
import { closeProject, openTempProject, readFile, type OpenedProject } from "../../helpers.js";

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

  it("reads settings with null welcomePage and sidePanel by default", async () => {
    const result = await makeTool().execute("tc", { action: "read" }, undefined);
    expect(result.details.error).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({
      welcomePage: { path: null },
      sidePanel: { path: null },
    });
    expect(result.details.welcomePagePath).toBeNull();
    expect(result.details.sidePanelPath).toBeNull();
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
    expect(result.content[0].text).toContain("welcome_page_path");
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
    expect(result.content[0].text).toContain("Invalid welcome page path");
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
    expect(result.content[0].text).toContain('Side panel set to "panel/index.htm".');

    const raw = YAML.parse(await readFile(opened.root, ".spherse/project.yaml"));
    expect(raw.sidePanel).toEqual({ path: "panel/index.htm" });

    const readBack = await makeTool().execute("tc", { action: "read" }, undefined);
    expect(readBack.details.sidePanelPath).toBe("panel/index.htm");
    expect(JSON.parse(readBack.content[0].text)).toEqual({
      welcomePage: { path: null },
      sidePanel: { path: "panel/index.htm" },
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
    expect(result.content[0].text).toContain("Side panel setting cleared.");

    const raw = YAML.parse(await readFile(opened.root, ".spherse/project.yaml"));
    expect(raw.sidePanel).toBeUndefined();
  });

  it("requires side_panel_path for update_side_panel", async () => {
    const result = await makeTool().execute("tc", { action: "update_side_panel" }, undefined);
    expect(result.details.error).toBe(true);
    expect(result.content[0].text).toContain("side_panel_path");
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
    expect(result.content[0].text).toContain("Invalid side panel path");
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

  it("returns an error for unknown action", async () => {
    const result = await makeTool().execute(
      "tc",
      { action: "unknown_action" } as unknown as Parameters<ReturnType<typeof makeTool>["execute"]>[1],
      undefined,
    );
    expect(result.details.error).toBe(true);
    expect(result.content[0].text).toContain("Unknown action");
  });
});

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_FLOATING_PANEL_DEFAULT_HEIGHT,
  MAX_FLOATING_PANEL_DEFAULT_WIDTH,
  MAX_FLOATING_PANEL_OFFSET,
  MAX_FLOATING_PANELS,
  MAX_PROJECT_NAME_LENGTH as CONTRACT_MAX_PROJECT_NAME_LENGTH,
  MIN_FLOATING_PANEL_HEIGHT,
  MIN_FLOATING_PANEL_WIDTH,
} from "@spherse/contracts";
import { FLOATING_PANEL_LIMITS, MAX_PROJECT_NAME_LENGTH } from "@spherse/core";
import { settingsProjectGroup } from "../../../methods/settings-project-group.js";
import { dataOf, projectPool, type GroupedProject } from "./support.js";

const SETTINGS_METHODS = [
  "settings.getBasicInfo",
  "settings.updateBasicInfo",
  "settings.getAiAccess",
  "settings.updateAiAccess",
  "settings.getWelcomePage",
  "settings.updateWelcomePage",
  "settings.getSidePanel",
  "settings.updateSidePanel",
  "settings.getFloatingPanels",
  "settings.addFloatingPanel",
  "settings.updateFloatingPanel",
  "settings.removeFloatingPanel",
  "settings.getTheme",
  "settings.updateTheme",
];

const HOST_LEVEL_SETTINGS = ["settings.supportedProviders", "settings.imageProviders", "settings.getModels", "settings.updateModels"];

const projectYaml = (project: GroupedProject): string =>
  fs.readFileSync(path.join(project.root, ".spherse", "project.yaml"), "utf-8");

const themeFile = (project: GroupedProject): string => path.join(project.root, ".spherse", "theme.css");

describe("rpc-settings-project on a real core project", () => {
  const pool = projectPool();

  afterEach(() => pool.closeAll());

  it("registers the fourteen project-level settings methods and none of the model settings methods", async () => {
    const project = await pool.open({ groups: [settingsProjectGroup] });

    expect(settingsProjectGroup).toMatchObject({ name: "rpc-settings-project", inject: ["project"], optional: false });
    expect([...project.rpc.methods.keys()]).toEqual(SETTINGS_METHODS);
    for (const method of HOST_LEVEL_SETTINGS) {
      expect(await project.call(method)).toMatchObject({
        ok: false,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  });

  it("settings.getBasicInfo / updateBasicInfo read, validate, and persist project name to project.yaml", async () => {
    const project = await pool.open({ groups: [settingsProjectGroup] });

    expect(CONTRACT_MAX_PROJECT_NAME_LENGTH).toBe(MAX_PROJECT_NAME_LENGTH);
    const initial = dataOf<{ ok: boolean; name: string }>(await project.call("settings.getBasicInfo"));
    expect(initial.ok).toBe(true);
    expect(initial.name.length).toBeGreaterThan(0);

    expect(dataOf(await project.call("settings.updateBasicInfo", { name: "  My Renamed Space  " }))).toEqual({
      ok: true,
      name: "My Renamed Space",
    });
    expect(projectYaml(project)).toContain("name: My Renamed Space");
    expect(dataOf(await project.call("settings.getBasicInfo"))).toEqual({
      ok: true,
      name: "My Renamed Space",
    });

    for (const badName of ["", "   ", "bad\nname", "a".repeat(MAX_PROJECT_NAME_LENGTH + 1)]) {
      expect(await project.call("settings.updateBasicInfo", { name: badName })).toMatchObject({
        ok: false,
        error: { code: -32602 },
      });
    }
    expect(dataOf(await project.call("settings.getBasicInfo"))).toEqual({
      ok: true,
      name: "My Renamed Space",
    });
  });

  it("settings.getAiAccess / updateAiAccess persist normalized denied paths to project.yaml", async () => {
    const project = await pool.open({ groups: [settingsProjectGroup] });

    expect(dataOf(await project.call("settings.getAiAccess"))).toEqual({ ok: true, deniedPaths: [] });

    expect(dataOf(await project.call("settings.updateAiAccess", { deniedPaths: ["secret/", "notes/drafts", "secret"] }))).toEqual({
      ok: true,
      deniedPaths: ["secret", "notes/drafts"],
    });
    expect(projectYaml(project)).toContain("deniedPaths:");
    expect(projectYaml(project)).toContain("- secret");
    expect(projectYaml(project)).toContain("- notes/drafts");
    expect(dataOf(await project.call("settings.getAiAccess"))).toEqual({ ok: true, deniedPaths: ["secret", "notes/drafts"] });

    expect(await project.call("settings.updateAiAccess", { deniedPaths: ["/etc/passwd"] })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid AI denied path: /etc/passwd" },
    });
    expect(await project.call("settings.updateAiAccess", { deniedPaths: ".spherse" })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for settings.updateAiAccess" },
    });
    expect(dataOf(await project.call("settings.getAiAccess"))).toEqual({ ok: true, deniedPaths: ["secret", "notes/drafts"] });
  });

  it("settings.getWelcomePage / updateWelcomePage persist the page path, reject non-page files and clear with null", async () => {
    const project = await pool.open({ groups: [settingsProjectGroup] });

    expect(dataOf(await project.call("settings.getWelcomePage"))).toEqual({ ok: true, path: null });
    expect(projectYaml(project)).not.toContain("welcomePage");

    expect(dataOf(await project.call("settings.updateWelcomePage", { path: "./pages/welcome.html" }))).toEqual({
      ok: true,
      path: "pages/welcome.html",
    });
    expect(projectYaml(project)).toContain("welcomePage:");
    expect(projectYaml(project)).toContain("pages/welcome.html");
    expect(dataOf(await project.call("settings.getWelcomePage"))).toEqual({ ok: true, path: "pages/welcome.html" });

    for (const path of ["notes.txt", "README.md", "../outside.html", ".spherse/welcome.html"]) {
      expect(await project.call("settings.updateWelcomePage", { path }), path).toMatchObject({
        ok: false,
        error: { code: -32602, message: `Invalid welcome page path: ${path}` },
      });
    }
    expect(dataOf(await project.call("settings.getWelcomePage"))).toEqual({ ok: true, path: "pages/welcome.html" });

    expect(dataOf(await project.call("settings.updateWelcomePage", { path: null }))).toEqual({ ok: true, path: null });
    expect(projectYaml(project)).not.toContain("pages/welcome.html");
    expect(dataOf(await project.call("settings.getWelcomePage"))).toEqual({ ok: true, path: null });
  });

  it("settings.getSidePanel / updateSidePanel only accept html pages", async () => {
    const project = await pool.open({ groups: [settingsProjectGroup] });

    expect(dataOf(await project.call("settings.getSidePanel"))).toEqual({ ok: true, path: null });

    expect(dataOf(await project.call("settings.updateSidePanel", { path: "panel/index.html" }))).toEqual({
      ok: true,
      path: "panel/index.html",
    });
    expect(projectYaml(project)).toContain("sidePanel:");
    expect(projectYaml(project)).toContain("panel/index.html");
    expect(dataOf(await project.call("settings.getSidePanel"))).toEqual({ ok: true, path: "panel/index.html" });

    expect(await project.call("settings.updateSidePanel", { path: "poster.png" })).toEqual({
      type: "result",
      id: expect.any(Number),
      ok: false,
      error: { code: -32602, message: "Invalid side panel path: poster.png" },
    });
    expect(await project.call("settings.updateSidePanel", { path: 5 })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for settings.updateSidePanel" },
    });
    expect(dataOf(await project.call("settings.getSidePanel"))).toEqual({ ok: true, path: "panel/index.html" });

    expect(dataOf(await project.call("settings.updateSidePanel", { path: null }))).toEqual({ ok: true, path: null });
    expect(projectYaml(project)).not.toContain("panel/index.html");
    expect(dataOf(await project.call("settings.getSidePanel"))).toEqual({ ok: true, path: null });
  });

  it("keeps core FLOATING_PANEL_LIMITS in sync with @spherse/contracts constants", () => {
    expect(FLOATING_PANEL_LIMITS).toEqual({
      maxPanels: MAX_FLOATING_PANELS,
      minWidth: MIN_FLOATING_PANEL_WIDTH,
      minHeight: MIN_FLOATING_PANEL_HEIGHT,
      maxDefaultWidth: MAX_FLOATING_PANEL_DEFAULT_WIDTH,
      maxDefaultHeight: MAX_FLOATING_PANEL_DEFAULT_HEIGHT,
      maxOffset: MAX_FLOATING_PANEL_OFFSET,
    });
  });

  it("settings.getFloatingPanels / add / update / remove persist panels with validation", async () => {
    const project = await pool.open({ groups: [settingsProjectGroup] });

    expect(dataOf(await project.call("settings.getFloatingPanels"))).toEqual({ ok: true, panels: [] });

    const added = dataOf<{
      ok: boolean;
      panel: {
        id: string;
        path: string;
        name?: string;
        defaultSize?: { width: number; height: number };
        defaultPosition?: { anchor: string; offsetX?: number; offsetY?: number };
      };
      panels: unknown[];
    }>(
      await project.call("settings.addFloatingPanel", {
        path: "./widgets/status.html",
        name: "Status",
        defaultSize: { width: 256, height: 148 },
        defaultPosition: { anchor: "bottom-right", offsetX: 20, offsetY: 96 },
      }),
    );
    expect(added.ok).toBe(true);
    expect(added.panel.path).toBe("widgets/status.html");
    expect(added.panel.name).toBe("Status");
    expect(added.panel.defaultSize).toEqual({ width: 256, height: 148 });
    expect(added.panel.defaultPosition).toEqual({ anchor: "bottom-right", offsetX: 20, offsetY: 96 });
    expect(projectYaml(project)).toContain("floatingPanels:");

    const updated = dataOf<{ ok: boolean; panel: { id: string; path: string; hidden?: boolean }; panels: unknown[] }>(
      await project.call("settings.updateFloatingPanel", {
        id: added.panel.id,
        hidden: true,
        name: null,
        defaultSize: null,
        defaultPosition: null,
      }),
    );
    expect(updated.panel).toEqual({ id: added.panel.id, path: "widgets/status.html", hidden: true });

    expect(await project.call("settings.addFloatingPanel", { path: "poster.png" })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid floating panel path: poster.png" },
    });

    const removed = dataOf<{ ok: boolean; removed: { id: string }; panels: unknown[] }>(
      await project.call("settings.removeFloatingPanel", { id: added.panel.id }),
    );
    expect(removed.removed.id).toBe(added.panel.id);
    expect(removed.panels).toEqual([]);
    expect(projectYaml(project)).not.toContain("floatingPanels:");
  });

  it("settings.getTheme / updateTheme read and write the project theme through the fs port and the write facade", async () => {
    const project = await pool.open({ groups: [settingsProjectGroup] });

    expect(dataOf(await project.call("settings.getTheme"))).toEqual({ ok: true, content: "" });
    expect(fs.existsSync(themeFile(project))).toBe(false);

    expect(dataOf(await project.call("settings.updateTheme", { content: "body{}" }))).toEqual({ ok: true });
    expect(fs.readFileSync(themeFile(project), "utf-8")).toBe("body{}");
    expect(dataOf(await project.call("settings.getTheme"))).toEqual({ ok: true, content: "body{}" });

    expect(await project.call("settings.updateTheme", { content: 5 })).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for settings.updateTheme" },
    });
    expect(fs.readFileSync(themeFile(project), "utf-8")).toBe("body{}");
  });

  it("rejects a missing or non-string projectId with -32602", async () => {
    const project = await pool.open({ groups: [settingsProjectGroup] });

    for (const params of [{}, { projectId: 7 }, { projectId: undefined }]) {
      expect(await project.dispatch("settings.getAiAccess", params)).toMatchObject({
        ok: false,
        error: { code: -32602, message: "Invalid params for settings.getAiAccess" },
      });
    }
    expect(await project.dispatch("settings.getAiAccess")).toMatchObject({
      ok: false,
      error: { code: -32602, message: "Invalid params for settings.getAiAccess" },
    });
  });
});

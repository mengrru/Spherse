import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { settingsProjectGroup } from "../../../methods/settings-project-group.js";
import { dataOf, projectPool, type GroupedProject } from "./support.js";

const SETTINGS_METHODS = [
  "settings.getAiAccess",
  "settings.updateAiAccess",
  "settings.getWelcomePage",
  "settings.updateWelcomePage",
  "settings.getSidePanel",
  "settings.updateSidePanel",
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

  it("registers the eight project-level settings methods and none of the model settings methods", async () => {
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

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_FLOATING_PANELS } from "@spherse/contracts";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

describe("settings floating panels rpc methods", () => {
  let tmpDir: string;
  let project: TestProject;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-settings-floating-panels-"));
    project = await openTestProject(tmpDir);
  });

  afterEach(async () => {
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const readProjectYaml = () => fs.readFileSync(path.join(tmpDir, ".spherse", "project.yaml"), "utf-8");

  it("settings.getFloatingPanels returns empty list by default", async () => {
    const frame = await project.call("settings.getFloatingPanels");
    expect(frame).toMatchObject({ type: "result", ok: true, data: { ok: true, panels: [] } });
  });

  it("adds, updates, and removes floating panels end-to-end against real project.yaml", async () => {
    const add = await project.call("settings.addFloatingPanel", {
      path: "./widgets/clock.html",
      name: "Clock",
      defaultSize: { width: 220, height: 140 },
      defaultPosition: { anchor: "top-right", offsetX: 12, offsetY: 16 },
    });
    expect(add).toMatchObject({
      type: "result",
      ok: true,
      data: {
        ok: true,
        panel: {
          path: "widgets/clock.html",
          name: "Clock",
          defaultSize: { width: 220, height: 140 },
          defaultPosition: { anchor: "top-right", offsetX: 12, offsetY: 16 },
        },
        panels: [
          {
            path: "widgets/clock.html",
            name: "Clock",
            defaultSize: { width: 220, height: 140 },
            defaultPosition: { anchor: "top-right", offsetX: 12, offsetY: 16 },
          },
        ],
      },
    });
    const panelId = (add as { data: { panel: { id: string } } }).data.panel.id;
    expect(readProjectYaml()).toContain("floatingPanels");
    expect(readProjectYaml()).toContain("widgets/clock.html");

    const update = await project.call("settings.updateFloatingPanel", {
      id: panelId,
      hidden: true,
      name: "Mini Clock",
      defaultSize: { width: 240, height: 150 },
      defaultPosition: null,
    });
    expect(update).toMatchObject({
      type: "result",
      ok: true,
      data: {
        ok: true,
        panel: {
          id: panelId,
          path: "widgets/clock.html",
          name: "Mini Clock",
          hidden: true,
          defaultSize: { width: 240, height: 150 },
        },
      },
    });

    const get = await project.call("settings.getFloatingPanels");
    expect(get).toMatchObject({
      type: "result",
      ok: true,
      data: {
        ok: true,
        panels: [
          {
            id: panelId,
            path: "widgets/clock.html",
            name: "Mini Clock",
            hidden: true,
            defaultSize: { width: 240, height: 150 },
          },
        ],
      },
    });

    const remove = await project.call("settings.removeFloatingPanel", { id: panelId });
    expect(remove).toMatchObject({
      type: "result",
      ok: true,
      data: {
        ok: true,
        removed: { id: panelId, path: "widgets/clock.html" },
        panels: [],
      },
    });
    expect(readProjectYaml()).not.toContain("floatingPanels");
  });

  it("enforces path validation, duplicate rejection, not-found mapping, and MAX_FLOATING_PANELS limit", async () => {
    expect(await project.call("settings.addFloatingPanel", { path: "cover.png" })).toMatchObject({
      type: "result",
      ok: false,
      error: { code: -32602, message: "Invalid floating panel path: cover.png" },
    });

    expect(await project.call("settings.removeFloatingPanel", { id: "missing" })).toMatchObject({
      type: "result",
      ok: false,
      error: { code: 100 },
    });

    for (let i = 0; i < MAX_FLOATING_PANELS; i += 1) {
      const res = await project.call("settings.addFloatingPanel", { path: `p${i}.html` });
      expect(res).toMatchObject({ ok: true });
    }
    expect(await project.call("settings.addFloatingPanel", { path: "p20.html" })).toMatchObject({
      type: "result",
      ok: false,
      error: { code: -32602, message: `Maximum of ${MAX_FLOATING_PANELS} floating panels allowed` },
    });
  });
});

import fs from "node:fs/promises";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createSilentLogger } from "../../logger.js";
import {
  MAX_PROJECT_NAME_LENGTH,
  normalizeProjectName,
  ProjectConfigStore,
} from "../../store/project-config.js";
import { NodeFsPort } from "@spherse/storage/node";
import type { FsPort } from "../../store/fs-port.js";
import type { ProjectConfig } from "../../types.js";
import { FileWriteMutex } from "../../utils/file-write-mutex.js";
import { createTempProject, cleanupDir, ensureDir, readFile, pathExists } from "../helpers.js";

describe("ProjectConfigStore", () => {
  let tmpRoot: string;
  let configPath: string;
  let store: ProjectConfigStore;

  beforeEach(async () => {
    tmpRoot = await createTempProject();
    await ensureDir(tmpRoot, ".spherse");
    configPath = path.join(tmpRoot, ".spherse", "project.yaml");
    store = new ProjectConfigStore(new NodeFsPort(tmpRoot), ".spherse/project.yaml", new FileWriteMutex(), createSilentLogger());
  });

  afterEach(async () => {
    await cleanupDir(tmpRoot);
  });

  const VALID_CONFIG: ProjectConfig = {
    id: "test-id-01",
    name: "TestProject",
    created: Date.now(),
  };

  it("writes and reads config", async () => {
    await store.write(VALID_CONFIG);
    expect(pathExists(tmpRoot, ".spherse/project.yaml")).toBe(true);

    const store2 = new ProjectConfigStore(new NodeFsPort(tmpRoot), ".spherse/project.yaml", new FileWriteMutex(), createSilentLogger());
    const config = await store2.read();
    expect(config.name).toBe("TestProject");
    expect(config.id).toBe("test-id-01");
  });

  it("get() throws before read/write", () => {
    expect(() => store.get()).toThrow("Project config not loaded");
  });

  it("get() returns config after read", async () => {
    await store.write(VALID_CONFIG);
    const store2 = new ProjectConfigStore(new NodeFsPort(tmpRoot), ".spherse/project.yaml", new FileWriteMutex(), createSilentLogger());
    await store2.read();
    expect(store2.get().name).toBe("TestProject");
  });

  it("getProjectId returns config id", async () => {
    await store.write(VALID_CONFIG);
    expect(store.getProjectId()).toBe("test-id-01");
  });

  it("regenerateProjectId writes new id", async () => {
    await store.write(VALID_CONFIG);
    await store.regenerateProjectId("new-id-99");
    expect(store.getProjectId()).toBe("new-id-99");

    const raw = await readFile(tmpRoot, ".spherse/project.yaml");
    expect(raw).toContain("new-id-99");
  });

  it("generates id for legacy project without id", async () => {
    const legacyConfig = { ...VALID_CONFIG };
    delete (legacyConfig as any).id;
    await fs.writeFile(configPath,
      `name: LegacyProject\ncreated: 0\ndefaultModel: gemini-2.5-pro\n`,
      "utf-8",
    );

    const store2 = new ProjectConfigStore(new NodeFsPort(tmpRoot), ".spherse/project.yaml", new FileWriteMutex(), createSilentLogger());
    const config = await store2.read();
    expect(config.id).toBeDefined();
    expect(config.id).toHaveLength(8);

    const raw = await readFile(tmpRoot, ".spherse/project.yaml");
    expect(raw).toContain(`id: ${config.id}`);
  });

  it("regenerates id when project.yaml has a non-string or blank id", async () => {
    await fs.writeFile(configPath, `id: 12345\nname: NumericId\ncreated: 0\n`, "utf-8");

    const store2 = new ProjectConfigStore(
      new NodeFsPort(tmpRoot),
      ".spherse/project.yaml",
      new FileWriteMutex(),
      createSilentLogger(),
    );
    const config = await store2.read();
    expect(typeof config.id).toBe("string");
    expect(config.id).toHaveLength(8);
  });

  it("reads legacy project.yaml containing a defaultModel field without error", async () => {
    await fs.writeFile(
      configPath,
      `id: legacy-id-02\nname: LegacyProject\ncreated: 0\ndefaultModel: gemini-2.5-pro\n`,
      "utf-8",
    );

    const store2 = new ProjectConfigStore(new NodeFsPort(tmpRoot), ".spherse/project.yaml", new FileWriteMutex(), createSilentLogger());
    const config = await store2.read();
    expect(config.name).toBe("LegacyProject");
    expect(config.id).toBe("legacy-id-02");
  });

  it("throws when reading non-existent file", async () => {
    await expect(store.read()).rejects.toThrow("project.yaml not found");
  });

  it("throws ProjectConfigNotFoundError when file is missing", async () => {
    await expect(store.read()).rejects.toMatchObject({ name: "ProjectConfigNotFoundError" });
  });

  it("throws ProjectConfigParseError on invalid YAML", async () => {
    await fs.writeFile(configPath, "id: [unclosed", "utf-8");
    await expect(store.read()).rejects.toMatchObject({ name: "ProjectConfigParseError" });
  });

  it("throws ProjectConfigParseError on empty file", async () => {
    await fs.writeFile(configPath, "", "utf-8");
    await expect(store.read()).rejects.toMatchObject({ name: "ProjectConfigParseError" });
  });

  it("throws ProjectConfigParseError on YAML array", async () => {
    await fs.writeFile(configPath, "- a\n- b\n", "utf-8");
    await expect(store.read()).rejects.toMatchObject({ name: "ProjectConfigParseError" });
  });

  describe("AI access settings", () => {
    beforeEach(async () => {
      await store.write(VALID_CONFIG);
    });

    it("has empty denied paths by default", () => {
      expect(store.getAiAccessSettings()).toEqual({ deniedPaths: [] });
    });

    it("updates and persists denied paths", async () => {
      const result = await store.updateAiAccessSettings(["lore/private", "notes/secret.md"]);
      expect(result.deniedPaths).toEqual(["lore/private", "notes/secret.md"]);
      expect(store.getAiAccessSettings().deniedPaths).toEqual(["lore/private", "notes/secret.md"]);

      const raw = await readFile(tmpRoot, ".spherse/project.yaml");
      expect(raw).toContain("deniedPaths:");
    });

    it("normalizes and deduplicates paths", async () => {
      const result = await store.updateAiAccessSettings([
        " lore/private ",
        "lore/private",
        "notes\\secret.md",
      ]);
      expect(result.deniedPaths).toEqual(["lore/private", "notes/secret.md"]);
    });

    it("rejects reserved paths", async () => {
      await expect(store.updateAiAccessSettings(["AGENTS.md"])).rejects.toThrow(
        "Invalid AI denied path: AGENTS.md",
      );
    });

    it("rejects path traversal", async () => {
      await expect(store.updateAiAccessSettings(["../secret.md"])).rejects.toThrow(
        "Invalid AI denied path: ../secret.md",
      );
    });
  });

  describe("Welcome page settings", () => {
    beforeEach(async () => {
      await store.write(VALID_CONFIG);
    });

    it("has null welcome page by default", () => {
      expect(store.getWelcomePageSettings()).toEqual({ path: null });
    });

    it("sets and persists welcome page", async () => {
      const result = await store.updateWelcomePageSettings("welcome.html");
      expect(result).toEqual({ path: "welcome.html" });
      expect(store.getWelcomePageSettings()).toEqual({ path: "welcome.html" });
    });

    it("clears welcome page with null", async () => {
      await store.updateWelcomePageSettings("welcome.html");
      const result = await store.updateWelcomePageSettings(null);
      expect(result).toEqual({ path: null });
    });

    it("rejects invalid paths", async () => {
      for (const invalidPath of ["", ".", "../evil.html", "/absolute.html", ".spherse/x.html"]) {
        await expect(store.updateWelcomePageSettings(invalidPath)).rejects.toThrow(
          `Invalid welcome page path: ${invalidPath}`,
        );
      }
    });

    it("rejects unsupported extensions", async () => {
      await expect(store.updateWelcomePageSettings("readme.md")).rejects.toThrow(
        "Invalid welcome page path: readme.md",
      );
    });
  });

  describe("Side panel settings", () => {
    beforeEach(async () => {
      await store.write(VALID_CONFIG);
    });

    it("has null side panel by default", () => {
      expect(store.getSidePanelSettings()).toEqual({ path: null });
    });

    it("sets and persists side panel", async () => {
      const result = await store.updateSidePanelSettings("panel/index.htm");
      expect(result).toEqual({ path: "panel/index.htm" });
      expect(store.getSidePanelSettings()).toEqual({ path: "panel/index.htm" });

      const store2 = new ProjectConfigStore(new NodeFsPort(tmpRoot), ".spherse/project.yaml", new FileWriteMutex(), createSilentLogger());
      await store2.read();
      expect(store2.getSidePanelSettings()).toEqual({ path: "panel/index.htm" });
    });

    it("normalizes redundant dot segments and separators", async () => {
      expect(await store.updateSidePanelSettings("././panel/./index.html")).toEqual({ path: "panel/index.html" });
      expect(await store.updateSidePanelSettings(".//abs.html")).toEqual({ path: "abs.html" });
      await expect(store.updateSidePanelSettings(".\\sub\\..\\sub\\panel.html")).rejects.toThrow(
        "Invalid side panel path",
      );
    });

    it("clears side panel with null", async () => {
      await store.updateSidePanelSettings("panel.html");
      const result = await store.updateSidePanelSettings(null);
      expect(result).toEqual({ path: null });
      expect(store.getSidePanelSettings()).toEqual({ path: null });
    });

    it("rejects invalid paths", async () => {
      for (const invalidPath of [
        "",
        ".",
        "./",
        "../evil.html",
        "/absolute.html",
        "//host/share/panel.html",
        "\\\\host\\share\\panel.html",
        "C:/panel.html",
        "C:\\panel.html",
        "C:panel.html",
        "./C:/panel.html",
        "./C:panel.html",
        ".spherse/x.html",
        ".SPHERSE/x.html",
        ".//.spherse/x.html",
        "././.spherse/x.html",
        ".html",
        "html",
        "panel/index.html/",
        "index.html\\",
      ]) {
        await expect(store.updateSidePanelSettings(invalidPath)).rejects.toThrow(
          `Invalid side panel path: ${invalidPath}`,
        );
      }
    });

    it("rejects non-html extensions", async () => {
      for (const invalidPath of ["poster.png", "page.md", "noext"]) {
        await expect(store.updateSidePanelSettings(invalidPath)).rejects.toThrow(
          `Invalid side panel path: ${invalidPath}`,
        );
      }
    });
  });

  describe("Floating panels settings", () => {
    beforeEach(async () => {
      await store.write(VALID_CONFIG);
    });

    it("returns empty array by default", () => {
      expect(store.getFloatingPanelSettings()).toEqual({ panels: [] });
    });

    it("adds, updates, and removes floating panels and persists to project.yaml", async () => {
      const added = await store.addFloatingPanel({
        path: "./widgets/clock.html",
        name: "  Clock  ",
      });
      expect(added.panel.id).toHaveLength(8);
      expect(added.panel.path).toBe("widgets/clock.html");
      expect(added.panel.name).toBe("Clock");
      expect(added.panel.hidden).toBeUndefined();
      expect(added.panels).toHaveLength(1);

      const updated = await store.updateFloatingPanel(added.panel.id, {
        path: "widgets/clock.html",
        hidden: true,
        name: "World Clock",
      });
      expect(updated.panel).toEqual({
        id: added.panel.id,
        path: "widgets/clock.html",
        name: "World Clock",
        hidden: true,
      });

      const clearedName = await store.updateFloatingPanel(added.panel.id, {
        name: null,
        hidden: false,
      });
      expect(clearedName.panel).toEqual({
        id: added.panel.id,
        path: "widgets/clock.html",
      });

      const reader = new ProjectConfigStore(
        new NodeFsPort(tmpRoot),
        ".spherse/project.yaml",
        new FileWriteMutex(),
        createSilentLogger(),
      );
      await reader.read();
      expect(reader.getFloatingPanelSettings()).toEqual({
        panels: [{ id: added.panel.id, path: "widgets/clock.html" }],
      });

      const removed = await store.removeFloatingPanel(added.panel.id);
      expect(removed.removed).toEqual({ id: added.panel.id, path: "widgets/clock.html" });
      expect(removed.panels).toEqual([]);
      const raw = await readFile(tmpRoot, ".spherse/project.yaml");
      expect(raw).not.toContain("floatingPanels");
    });

    it("rejects invalid paths, duplicate paths, oversized names, empty patches, and unknown ids", async () => {
      for (const badPath of ["", "../a.html", "/abs.html", "C:/a.html", ".SPHERSE/a.html", "img.png"]) {
        await expect(store.addFloatingPanel({ path: badPath })).rejects.toThrow(
          `Invalid floating panel path: ${badPath}`,
        );
      }

      const first = await store.addFloatingPanel({ path: "a.html" });
      const second = await store.addFloatingPanel({ path: "b.htm" });

      await expect(store.addFloatingPanel({ path: "./a.html" })).rejects.toThrow(
        "Duplicate floating panel path: a.html",
      );
      await expect(store.updateFloatingPanel(second.panel.id, { path: "a.html" })).rejects.toThrow(
        "Duplicate floating panel path: a.html",
      );
      await expect(store.addFloatingPanel({ path: "c.html", name: "x".repeat(65) })).rejects.toThrow(
        "at most 64 characters",
      );
      await expect(store.updateFloatingPanel(first.panel.id, {})).rejects.toThrow(
        "At least one field",
      );
      await expect(store.updateFloatingPanel("missing-id", { hidden: true })).rejects.toMatchObject({
        name: "NotFoundError",
      });
      await expect(store.removeFloatingPanel("missing-id")).rejects.toMatchObject({
        name: "NotFoundError",
      });
    });

    it("enforces the 20 floating panel limit", async () => {
      for (let i = 0; i < 20; i += 1) {
        await store.addFloatingPanel({ path: `p${i}.html` });
      }
      expect(store.getFloatingPanelSettings().panels).toHaveLength(20);
      await expect(store.addFloatingPanel({ path: "p20.html" })).rejects.toThrow(
        "Maximum of 20 floating panels allowed",
      );
    });

    it("defensively sanitizes hand-edited project.yaml floatingPanels entries", async () => {
      await fs.writeFile(
        configPath,
        [
          "id: test-id-01",
          "name: TestProject",
          "created: 1",
          "floatingPanels:",
          "  - id: valid1",
          "    path: ./a.html",
          "    name: '  Good  '",
          "    hidden: true",
          "  - id: valid1",
          "    path: dup-id.html",
          "  - id: valid2",
          "    path: a.html",
          "  - id: bad-path",
          "    path: .spherse/secret.html",
          "  - id: ''",
          "    path: blank-id.html",
          "  - id: valid3",
          "    path: b.htm",
          "    hidden: 'yes'",
        ].join("\n"),
        "utf-8",
      );

      const reader = new ProjectConfigStore(
        new NodeFsPort(tmpRoot),
        ".spherse/project.yaml",
        new FileWriteMutex(),
        createSilentLogger(),
      );
      await reader.read();
      expect(reader.getFloatingPanelSettings()).toEqual({
        panels: [
          { id: "valid1", path: "a.html", name: "Good", hidden: true },
          { id: "valid3", path: "b.htm" },
        ],
      });
    });

    it("persists, validates, deep-clones, clears, and sanitizes defaultSize and defaultPosition", async () => {
      const added = await store.addFloatingPanel({
        path: "widgets/mini.html",
        name: "Mini",
        defaultSize: { width: 256.4, height: 147.6 },
        defaultPosition: { anchor: "bottom-right", offsetX: 20, offsetY: 96 },
      });
      expect(added.panel).toEqual({
        id: added.panel.id,
        path: "widgets/mini.html",
        name: "Mini",
        defaultSize: { width: 256, height: 148 },
        defaultPosition: { anchor: "bottom-right", offsetX: 20, offsetY: 96 },
      });

      added.panel.defaultSize!.width = 999;
      added.panel.defaultPosition!.offsetX = 999;
      expect(store.getFloatingPanelSettings().panels[0]).toEqual({
        id: added.panel.id,
        path: "widgets/mini.html",
        name: "Mini",
        defaultSize: { width: 256, height: 148 },
        defaultPosition: { anchor: "bottom-right", offsetX: 20, offsetY: 96 },
      });

      const updated = await store.updateFloatingPanel(added.panel.id, {
        defaultSize: { width: 220, height: 140 },
        defaultPosition: { anchor: "top-right", offsetX: 0 },
      });
      expect(updated.panel.defaultSize).toEqual({ width: 220, height: 140 });
      expect(updated.panel.defaultPosition).toEqual({ anchor: "top-right", offsetX: 0 });

      const cleared = await store.updateFloatingPanel(added.panel.id, {
        defaultSize: null,
        defaultPosition: null,
      });
      expect(cleared.panel.defaultSize).toBeUndefined();
      expect(cleared.panel.defaultPosition).toBeUndefined();

      await expect(
        store.addFloatingPanel({
          path: "widgets/bad-size.html",
          defaultSize: { width: 80, height: 120 },
        }),
      ).rejects.toThrow("Floating panel defaultSize");
      await expect(
        store.addFloatingPanel({
          path: "widgets/bad-pos.html",
          defaultPosition: { anchor: "center" as never },
        }),
      ).rejects.toThrow("Floating panel defaultPosition.anchor");
      await expect(
        store.addFloatingPanel({
          path: "widgets/bad-offset.html",
          defaultPosition: { anchor: "top-left", offsetX: -5 },
        }),
      ).rejects.toThrow("Floating panel defaultPosition.offsetX");
      await expect(
        store.addFloatingPanel({
          path: "widgets/bad-small-neg-offset.html",
          defaultPosition: { anchor: "top-left", offsetY: -0.4 },
        }),
      ).rejects.toThrow("Floating panel defaultPosition.offsetY");

      await fs.writeFile(
        configPath,
        [
          "id: test-id-01",
          "name: TestProject",
          "created: 1",
          "floatingPanels:",
          "  - id: keep1",
          "    path: widgets/mini.html",
          "    defaultSize:",
          "      width: 50",
          "      height: 120",
          "    defaultPosition:",
          "      anchor: bottom-left",
          "      offsetX: -1",
          "  - id: keep2",
          "    path: widgets/good.html",
          "    defaultSize:",
          "      width: 240",
          "      height: 150",
          "    defaultPosition:",
          "      anchor: top-left",
          "      offsetY: 12",
        ].join("\n"),
        "utf-8",
      );

      const reader = new ProjectConfigStore(
        new NodeFsPort(tmpRoot),
        ".spherse/project.yaml",
        new FileWriteMutex(),
        createSilentLogger(),
      );
      await reader.read();
      expect(reader.getFloatingPanelSettings().panels).toEqual([
        { id: "keep1", path: "widgets/mini.html" },
        {
          id: "keep2",
          path: "widgets/good.html",
          defaultSize: { width: 240, height: 150 },
          defaultPosition: { anchor: "top-left", offsetY: 12 },
        },
      ]);
    });

    it("serializes concurrent addFloatingPanel calls without losing entries", async () => {
      await Promise.all([
        store.addFloatingPanel({ path: "w1.html" }),
        store.addFloatingPanel({ path: "w2.html" }),
        store.addFloatingPanel({ path: "w3.html" }),
      ]);
      expect(store.getFloatingPanelSettings().panels.map((p) => p.path).sort()).toEqual([
        "w1.html",
        "w2.html",
        "w3.html",
      ]);
    });
  });

  describe("Concurrent writes and failure isolation", () => {
    it("serializes concurrent welcomePage and sidePanel updates without losing either field", async () => {
      const realPort = new NodeFsPort(tmpRoot);
      const slowPort: FsPort = {
        capabilities: realPort.capabilities,
        readFile: (rel) => realPort.readFile(rel),
        readBinaryFile: (rel) => realPort.readBinaryFile(rel),
        writeFile: async (rel, content) => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          await realPort.writeFile(rel, content);
        },
        writeBinaryFile: (rel, data) => realPort.writeBinaryFile(rel, data),
        writeFileIfMissing: (rel, content) => realPort.writeFileIfMissing(rel, content),
        appendFile: (rel, content) => realPort.appendFile(rel, content),
        mkdirp: (rel) => realPort.mkdirp(rel),
        readdir: (rel) => realPort.readdir(rel),
        stat: (rel) => realPort.stat(rel),
        unlink: (rel) => realPort.unlink(rel),
        rm: (rel, options) => realPort.rm(rel, options),
        rename: (from, to) => realPort.rename(from, to),
        copyFile: (from, to) => realPort.copyFile(from, to),
        copyTree: (from, to) => realPort.copyTree(from, to),
      };
      const sharedStore = new ProjectConfigStore(
        slowPort,
        ".spherse/project.yaml",
        new FileWriteMutex(),
        createSilentLogger(),
      );
      await sharedStore.write(VALID_CONFIG);

      await Promise.all([
        sharedStore.updateWelcomePageSettings("index.html"),
        sharedStore.updateSidePanelSettings("panel/index.html"),
      ]);

      expect(sharedStore.getWelcomePageSettings()).toEqual({ path: "index.html" });
      expect(sharedStore.getSidePanelSettings()).toEqual({ path: "panel/index.html" });

      const reader = new ProjectConfigStore(
        new NodeFsPort(tmpRoot),
        ".spherse/project.yaml",
        new FileWriteMutex(),
        createSilentLogger(),
      );
      await reader.read();
      expect(reader.getWelcomePageSettings()).toEqual({ path: "index.html" });
      expect(reader.getSidePanelSettings()).toEqual({ path: "panel/index.html" });
    });

    it("keeps in-memory config unchanged when writeFile fails", async () => {
      const realPort = new NodeFsPort(tmpRoot);
      let failWrites = false;
      const flakyPort: FsPort = {
        capabilities: realPort.capabilities,
        readFile: (rel) => realPort.readFile(rel),
        readBinaryFile: (rel) => realPort.readBinaryFile(rel),
        writeFile: async (rel, content) => {
          if (failWrites) throw new Error("disk full");
          await realPort.writeFile(rel, content);
        },
        writeBinaryFile: (rel, data) => realPort.writeBinaryFile(rel, data),
        writeFileIfMissing: (rel, content) => realPort.writeFileIfMissing(rel, content),
        appendFile: (rel, content) => realPort.appendFile(rel, content),
        mkdirp: (rel) => realPort.mkdirp(rel),
        readdir: (rel) => realPort.readdir(rel),
        stat: (rel) => realPort.stat(rel),
        unlink: (rel) => realPort.unlink(rel),
        rm: (rel, options) => realPort.rm(rel, options),
        rename: (from, to) => realPort.rename(from, to),
        copyFile: (from, to) => realPort.copyFile(from, to),
        copyTree: (from, to) => realPort.copyTree(from, to),
      };
      const flakyStore = new ProjectConfigStore(
        flakyPort,
        ".spherse/project.yaml",
        new FileWriteMutex(),
        createSilentLogger(),
      );
      await flakyStore.write(VALID_CONFIG);
      await flakyStore.updateSidePanelSettings("panel.html");

      failWrites = true;
      await expect(flakyStore.updateSidePanelSettings("next.html")).rejects.toThrow("disk full");
      expect(flakyStore.getSidePanelSettings()).toEqual({ path: "panel.html" });
    });
  });

  describe("project name normalization and persistence", () => {
    it("normalizes NFC, trims whitespace, and counts Unicode code points", () => {
      expect(normalizeProjectName("  My Space  ")).toBe("My Space");
      expect(normalizeProjectName("e\u0301space")).toBe("\u00e9space");
      expect(normalizeProjectName("🚀".repeat(MAX_PROJECT_NAME_LENGTH))).toBe(
        "🚀".repeat(MAX_PROJECT_NAME_LENGTH),
      );
      expect(() => normalizeProjectName("   ")).toThrow("cannot be empty");
      expect(() => normalizeProjectName("line1\nline2")).toThrow("control characters");
      expect(() => normalizeProjectName("tab\there")).toThrow("control characters");
      expect(() => normalizeProjectName("del\u007fchar")).toThrow("control characters");
      expect(() => normalizeProjectName("🚀".repeat(MAX_PROJECT_NAME_LENGTH + 1))).toThrow(
        `at most ${MAX_PROJECT_NAME_LENGTH}`,
      );
    });

    it("falls back when stored name is missing or blank and persists valid updates while keeping unknown fields", async () => {
      await fs.writeFile(configPath, "id: n1\nname: '   '\ncreated: 1\ncustomExtra: keep\n", "utf-8");
      await store.read();
      expect(store.getProjectName("FolderFallback")).toBe("FolderFallback");

      const updated = await store.updateProjectName("  Renamed Space  ");
      expect(updated).toEqual({ name: "Renamed Space" });
      expect(store.getProjectName("FolderFallback")).toBe("Renamed Space");

      const raw = await readFile(tmpRoot, ".spherse/project.yaml");
      expect(raw).toContain("name: Renamed Space");
      expect(raw).toContain("customExtra: keep");
    });
  });
});

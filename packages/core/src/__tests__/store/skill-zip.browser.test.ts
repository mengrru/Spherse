import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import { ConflictError, ValidationError } from "../../errors.js";
import { OpfsFsPort } from "../../store/opfs-fs-port.js";
import { SkillStore } from "../../store/skill.js";
import { FileWriteMutex } from "../../utils/file-write-mutex.js";
import { installBrowserPolyfills } from "../host/browser-polyfills.js";

installBrowserPolyfills();

function makeSkillZip(
  folder: string,
  extraFiles: Record<string, string | Uint8Array> = {},
  skillMdContent?: string,
): Uint8Array {
  const entries: Record<string, Uint8Array> = {
    [`${folder}/`]: new Uint8Array(0),
    [`${folder}/SKILL.md`]: strToU8(
      skillMdContent ?? `---\nname: ${folder}\ndescription: Browser skill\nversion: 1.0.0\n---\n\nRun smoothly.\n`,
    ),
  };
  for (const [rel, val] of Object.entries(extraFiles)) {
    entries[`${folder}/${rel}`] = typeof val === "string" ? strToU8(val) : val;
  }
  return zipSync(entries);
}

describe("SkillStore.installSkillBytes (browser OPFS)", () => {
  let fsPort: OpfsFsPort;
  let store: SkillStore;

  beforeEach(async () => {
    const rootName = `skill-zip-browser-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    fsPort = await OpfsFsPort.open(rootName);
    store = new SkillStore(fsPort, ".spherse/skills", new FileWriteMutex());
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fsPort.destroy();
  });

  it("installs a skill zip with nested and UTF-8 files into OPFS", async () => {
    const zipBytes = makeSkillZip("demo-skill", {
      "references/小屋模块手册.md": "# 手册",
      "assets/pic.bin": new Uint8Array([1, 2, 3, 4]),
    });

    const installed = await store.installSkillBytes(zipBytes);

    expect(installed.name).toBe("demo-skill");
    expect(installed.version).toBe("1.0.0");
    expect(installed.files).toEqual(["assets/pic.bin", "references/小屋模块手册.md"]);
    expect(await fsPort.readFile(".spherse/skills/demo-skill/references/小屋模块手册.md")).toBe("# 手册");
    expect(await fsPort.readBinaryFile(".spherse/skills/demo-skill/assets/pic.bin")).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );
  });

  it("rejects duplicate install without overwrite and replaces cleanly with overwrite", async () => {
    const v1 = makeSkillZip("demo-skill", { "references/old.md": "old" });
    await store.installSkillBytes(v1);

    await expect(store.installSkillBytes(v1)).rejects.toBeInstanceOf(ConflictError);

    const v2 = makeSkillZip(
      "demo-skill",
      { "references/new.md": "new" },
      "---\nname: demo-skill\ndescription: Updated\nversion: 2.0.0\n---\n\nNew body.\n",
    );
    const updated = await store.installSkillBytes(v2, { overwrite: true });

    expect(updated.version).toBe("2.0.0");
    expect(updated.files).toEqual(["references/new.md"]);
    expect(await fsPort.stat(".spherse/skills/demo-skill/references/old.md")).toBeNull();
    expect(await fsPort.readFile(".spherse/skills/demo-skill/references/new.md")).toBe("new");
  });

  it("rolls back cleanly without merging partial new files when overwrite rename fails on OPFS", async () => {
    const v1 = makeSkillZip("demo-skill", { "references/v1.md": "keep-me" });
    await store.installSkillBytes(v1);

    const originalRename = fsPort.rename.bind(fsPort);
    let renameCalls = 0;
    vi.spyOn(fsPort, "rename").mockImplementation(async (from, to) => {
      renameCalls += 1;
      if (renameCalls === 2) {
        await fsPort.writeFile(".spherse/skills/demo-skill/references/partial-v2.md", "corrupt");
        throw new DOMException("quota exceeded", "QuotaExceededError");
      }
      return originalRename(from, to);
    });

    const v2 = makeSkillZip(
      "demo-skill",
      { "references/v2.md": "v2" },
      "---\nname: demo-skill\ndescription: V2\nversion: 2.0.0\n---\n\nV2\n",
    );
    await expect(store.installSkillBytes(v2, { overwrite: true })).rejects.toThrow(/quota exceeded/);

    expect(await fsPort.stat(".spherse/skills/demo-skill/references/partial-v2.md")).toBeNull();
    expect(await fsPort.readFile(".spherse/skills/demo-skill/references/v1.md")).toBe("keep-me");
    const restored = await store.get("demo-skill");
    expect(restored?.version).toBe("1.0.0");
  });

  it("cleans up partial target directory when a fresh install rename fails on OPFS", async () => {
    vi.spyOn(fsPort, "rename").mockImplementation(async () => {
      await fsPort.writeFile(".spherse/skills/fresh-fail/partial.md", "half-written");
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });

    await expect(store.installSkillBytes(makeSkillZip("fresh-fail"))).rejects.toThrow(/quota exceeded/);
    expect(await fsPort.stat(".spherse/skills/fresh-fail")).toBeNull();
  });

  it("wraps malformed YAML frontmatter into ValidationError without touching OPFS", async () => {
    const bad = makeSkillZip("bad-yaml", {}, "---\nname: [unclosed\n---\nbody");

    await expect(store.installSkillBytes(bad)).rejects.toBeInstanceOf(ValidationError);
    expect(await fsPort.stat(".spherse/skills/bad-yaml")).toBeNull();
  });
});

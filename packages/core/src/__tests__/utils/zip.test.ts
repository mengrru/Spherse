import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { strToU8, Zip, ZipDeflate, zipSync } from "fflate";
import { ProjectConfigNotFoundError, ValidationError } from "../../errors.js";
import { NodeFsPort } from "../../node/node-fs-port.js";
import {
  exportProjectZip,
  isProjectExportSkippedEntry,
  parseLocalProjectZip,
} from "../../store/project-zip.js";
import {
  packFsPortToZip,
  parseProjectZipArchive,
  parseSingleRootZip,
  sanitizeZipRootFolderName,
  SKILL_ZIP_LIMITS,
  type ZipExtractLimits,
} from "../../utils/zip.js";

const SMALL_LIMITS: ZipExtractLimits = {
  maxZipBytes: 1024 * 1024,
  maxEntries: 50,
  maxEntryBytes: 64 * 1024,
  maxTotalBytes: 128 * 1024,
};

function zipWithDataDescriptor(name: string, content: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  const z = new Zip((err, data) => {
    if (err) throw err;
    chunks.push(data);
  });
  const entry = new ZipDeflate(name, { level: 6 });
  z.add(entry);
  entry.push(content, true);
  z.end();
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

function forgeLocalHeaderOriginalSize(zipBytes: Uint8Array, forgedSize: number): Uint8Array {
  const copy = new Uint8Array(zipBytes);
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50) {
    throw new Error("expected ZIP local file header signature");
  }
  view.setUint32(22, forgedSize, true);
  return copy;
}

describe("parseSingleRootZip", () => {
  it("parses valid archives including Chinese/Emoji filenames and empty files", () => {
    const bytes = zipSync({
      "world/": new Uint8Array(0),
      "world/入学资料/": new Uint8Array(0),
      "world/入学资料/📋 Mengru · 学生档案.html": strToU8("<h1>hi</h1>"),
      "world/🪄 魔法手机-通用模板.html": strToU8("<p>magic</p>"),
      "world/empty.css": new Uint8Array(0),
    });

    const archive = parseSingleRootZip(bytes, SMALL_LIMITS, { label: "project" });

    expect(archive.folderName).toBe("world");
    expect(archive.dirs).toEqual(["入学资料"]);
    expect(archive.files.map((f) => f.relPath).sort()).toEqual([
      "empty.css",
      "入学资料/📋 Mengru · 学生档案.html",
      "🪄 魔法手机-通用模板.html",
    ]);
    const empty = archive.files.find((f) => f.relPath === "empty.css")!;
    expect(empty.data.byteLength).toBe(0);
    const html = archive.files.find((f) => f.relPath === "入学资料/📋 Mengru · 学生档案.html")!;
    expect(new TextDecoder("utf-8").decode(html.data)).toBe("<h1>hi</h1>");
  });

  it("handles Data Descriptor (GPB bit 3) entries where originalSize is omitted in LFH", () => {
    const bytes = zipWithDataDescriptor("pkg/readme.md", strToU8("hello descriptor"));

    const archive = parseSingleRootZip(bytes, SMALL_LIMITS, { label: "project" });

    expect(archive.folderName).toBe("pkg");
    expect(archive.files).toHaveLength(1);
    expect(new TextDecoder("utf-8").decode(archive.files[0].data)).toBe("hello descriptor");
  });

  it("rejects empty buffer and empty zip archive", () => {
    expect(() => parseSingleRootZip(new Uint8Array(0), SMALL_LIMITS, { label: "skill" })).toThrow(ValidationError);
    expect(() => parseSingleRootZip(zipSync({}), SMALL_LIMITS, { label: "skill" })).toThrow(ValidationError);
  });

  it("rejects leading/trailing whitespace in top-level folder name", () => {
    const bytes = zipSync({ " padded /readme.md": strToU8("x") });
    expect(() => parseSingleRootZip(bytes, SMALL_LIMITS, { label: "project" })).toThrow(ValidationError);
  });

  it.each([
    "/abs/file.txt",
    "\\win\\file.txt",
    "C:/drive/file.txt",
    "pkg/../escape.txt",
    "pkg/a/../../escape.txt",
    "pkg/a\\..\\..\\escape.txt",
    "pkg/null\0byte.txt",
  ])("rejects escaping path %j", (badPath) => {
    const bytes = zipSync({
      "pkg/ok.txt": strToU8("ok"),
      [badPath]: strToU8("evil"),
    });
    expect(() => parseSingleRootZip(bytes, SMALL_LIMITS, { label: "project" })).toThrow(
      /zip entry escapes extraction directory/,
    );
  });

  it.each(["pkg/./a.txt", "pkg//a.txt", "pkg/sub\\file.txt"])("rejects malformed sub-path %j", (badPath) => {
    const bytes = zipSync({ [badPath]: strToU8("x") });
    expect(() => parseSingleRootZip(bytes, SMALL_LIMITS, { label: "project" })).toThrow(ValidationError);
  });

  it("rejects file-vs-dir path conflicts before extraction", () => {
    const bytes = zipSync({
      "pkg/node": strToU8("file"),
      "pkg/node/child.txt": strToU8("nested"),
    });
    expect(() => parseSingleRootZip(bytes, SMALL_LIMITS, { label: "project" })).toThrow(/path conflict/);
  });

  it("rejects dir-vs-file path conflicts before extraction", () => {
    const bytes = zipSync({
      "pkg/node/": new Uint8Array(0),
      "pkg/node": strToU8("file"),
    });
    expect(() => parseSingleRootZip(bytes, SMALL_LIMITS, { label: "project" })).toThrow(/path conflict/);
  });

  it("enforces maxZipBytes and maxEntries limits", () => {
    const smallZip = zipSync({ "pkg/a.txt": strToU8("hello") });
    expect(() =>
      parseSingleRootZip(smallZip, { ...SMALL_LIMITS, maxZipBytes: 10 }, { label: "skill" }),
    ).toThrow(/exceeds size limit/);

    const manyEntries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 6; i += 1) {
      manyEntries[`pkg/f-${i}.txt`] = strToU8("x");
    }
    expect(() =>
      parseSingleRootZip(zipSync(manyEntries), { ...SMALL_LIMITS, maxEntries: 5 }, { label: "skill" }),
    ).toThrow(/exceeds entry limit/);
  });

  it("rejects forged uncompressed-size zip bomb during chunked inflate", () => {
    const huge = new Uint8Array(256 * 1024);
    const validZip = zipSync({ "pkg/bomb.bin": [huge, { level: 9 }] });
    expect(validZip.byteLength).toBeLessThan(10_000);
    const forged = forgeLocalHeaderOriginalSize(validZip, 10);

    expect(() => parseSingleRootZip(forged, SMALL_LIMITS, { label: "skill" })).toThrow(
      /zip entry exceeds size limit/,
    );
  });

  it("rejects archives exceeding total uncompressed size across multiple entries", () => {
    const part = new Uint8Array(50 * 1024);
    const bytes = zipSync({
      "pkg/a.bin": [part, { level: 9 }],
      "pkg/b.bin": [part, { level: 9 }],
      "pkg/c.bin": [part, { level: 9 }],
    });
    expect(() => parseSingleRootZip(bytes, SMALL_LIMITS, { label: "project" })).toThrow(
      /exceeds uncompressed size limit/,
    );
  });

  it("rejects truncated zip archives including entry-boundary, LFH, and central-directory truncations", () => {
    const payload = new Uint8Array(40 * 1024);
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31) & 0xff;
    const valid = zipSync({ "pkg/data.bin": [payload, { level: 6 }] });
    const truncated = valid.subarray(0, Math.floor(valid.byteLength / 2));
    expect(() => parseSingleRootZip(truncated, SKILL_ZIP_LIMITS, { label: "skill" })).toThrow(ValidationError);

    const multi = zipSync({
      "proj/a.txt": [strToU8("alpha"), { level: 0 }],
      "proj/b.txt": [strToU8("beta"), { level: 0 }],
    });
    const secondLfhOffset = multi.findIndex(
      (_, idx) =>
        idx > 0 &&
        multi[idx] === 0x50 &&
        multi[idx + 1] === 0x4b &&
        multi[idx + 2] === 0x03 &&
        multi[idx + 3] === 0x04,
    );
    expect(secondLfhOffset).toBeGreaterThan(0);
    expect(() => parseSingleRootZip(multi.subarray(0, secondLfhOffset), SMALL_LIMITS, { label: "project" })).toThrow(
      /truncated or corrupted/,
    );
    expect(() => parseSingleRootZip(multi.subarray(0, secondLfhOffset + 10), SMALL_LIMITS, { label: "project" })).toThrow(
      /truncated or corrupted/,
    );
    expect(() => parseSingleRootZip(multi.subarray(0, multi.byteLength - 10), SMALL_LIMITS, { label: "project" })).toThrow(
      /truncated or corrupted/,
    );
  });

  it("supports a valid archive containing only an empty top-level directory", () => {
    const bytes = zipSync({ "empty-world/": new Uint8Array(0) });
    const archive = parseSingleRootZip(bytes, SMALL_LIMITS, { label: "project" });
    expect(archive).toEqual({ folderName: "empty-world", dirs: [], files: [] });
  });

  it("rejects unsupported zip compression methods", () => {
    const bytes = new Uint8Array(zipSync({ "pkg/a.txt": [strToU8("hello"), { level: 0 }] }));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint16(8, 12, true);
    expect(() => parseSingleRootZip(bytes, SMALL_LIMITS, { label: "skill" })).toThrow(
      /unsupported zip compression method/,
    );
  });

  it("skips filtered entries without decompressing or including them", () => {
    const hugeSkipped = new Uint8Array(256 * 1024);
    const bytes = zipSync({
      "world/.spherse/agents/a/sessions.db": [hugeSkipped, { level: 9 }],
      "world/.spherse/agents/a/profile.md": strToU8("hi"),
    });

    const archive = parseSingleRootZip(bytes, SMALL_LIMITS, {
      label: "project",
      skipEntry: (rel) => rel.endsWith(".db"),
    });

    expect(archive.files.map((f) => f.relPath)).toEqual([".spherse/agents/a/profile.md"]);
  });
});

describe("parseLocalProjectZip", () => {
  it("strips single top-level directory, ignores macOS junk, and extracts projectName", () => {
    const bytes = zipSync({
      "MyWorld/": new Uint8Array(0),
      "MyWorld/.spherse/project.yaml": strToU8("id: abc12345\nname: 我的世界\ncreated: 1\n"),
      "MyWorld/.spherse/agents/a/sessions/s1/meta.json": strToU8('{"id":"s1"}'),
      "MyWorld/.DS_Store": strToU8("junk"),
      "MyWorld/notes/.DS_Store": strToU8("junk"),
      "MyWorld/notes/Thumbs.db": strToU8("junk"),
      "MyWorld/notes/hello.md": strToU8("# Hi"),
      "__MACOSX/": new Uint8Array(0),
      "__MACOSX/MyWorld/._hello.md": strToU8("appledouble"),
    });

    const archive = parseLocalProjectZip(bytes);

    expect(archive.folderName).toBe("MyWorld");
    expect(archive.projectName).toBe("我的世界");
    expect(archive.files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/agents/a/sessions/s1/meta.json",
      ".spherse/project.yaml",
      "notes/hello.md",
    ]);
  });

  it("supports flat project zips including archives containing only .spherse/", () => {
    const flatBytes = zipSync({
      ".spherse/project.yaml": strToU8("id: flat01\nname: Flat World\ncreated: 1\n"),
      "AGENTS.md": strToU8("# Agents"),
      "__MACOSX/._AGENTS.md": strToU8("junk"),
    });

    const flat = parseLocalProjectZip(flatBytes);
    expect(flat.folderName).toBe("");
    expect(flat.projectName).toBe("Flat World");
    expect(flat.files.map((f) => f.relPath).sort()).toEqual([".spherse/project.yaml", "AGENTS.md"]);

    const onlyMetaBytes = zipSync({
      ".spherse/project.yaml": strToU8("id: flat02\ncreated: 1\n"),
    });
    const onlyMeta = parseLocalProjectZip(onlyMetaBytes);
    expect(onlyMeta.folderName).toBe("");
    expect(onlyMeta.projectName).toBeUndefined();
    expect(onlyMeta.files.map((f) => f.relPath)).toEqual([".spherse/project.yaml"]);
  });

  it("normalizes Windows backslash separators while rejecting traversal", () => {
    const validWin = zipSync({
      "WinWorld\\.spherse\\project.yaml": strToU8("id: win1\nname: Win\ncreated: 1\n"),
      "WinWorld\\docs\\readme.md": strToU8("hello"),
    });
    const parsed = parseLocalProjectZip(validWin);
    expect(parsed.folderName).toBe("WinWorld");
    expect(parsed.files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "docs/readme.md",
    ]);

    const escapeWin = zipSync({
      "WinWorld\\..\\evil.txt": strToU8("nope"),
    });
    expect(() => parseLocalProjectZip(escapeWin)).toThrow(ValidationError);
  });

  it("throws ProjectConfigNotFoundError when .spherse/project.yaml is missing (including .spherse-only zips)", () => {
    const skillZip = zipSync({
      "my-skill/SKILL.md": strToU8("---\nname: my-skill\n---\n"),
    });
    expect(() => parseLocalProjectZip(skillZip)).toThrow(ProjectConfigNotFoundError);

    const metaWithoutConfig = zipSync({
      ".spherse/agents/a/profile.md": strToU8("---\nname: A\n---\n"),
    });
    expect(() => parseLocalProjectZip(metaWithoutConfig)).toThrow(ProjectConfigNotFoundError);
  });

  it("handles dot-prefixed wrapper folders safely by stripping without exposing invalid folderName", () => {
    const bytes = zipSync({
      ".backup-world/.spherse/project.yaml": strToU8("id: dot1\ncreated: 1\n"),
      ".backup-world/index.html": strToU8("<h1>Hi</h1>"),
    });

    const parsed = parseLocalProjectZip(bytes);
    expect(parsed.folderName).toBe("");
    expect(parsed.files.map((f) => f.relPath).sort()).toEqual([".spherse/project.yaml", "index.html"]);
  });

  it("rejects malformed or non-object project.yaml before extraction", () => {
    const badYaml = zipSync({
      "bad/.spherse/project.yaml": strToU8("id: [broken"),
    });
    expect(() => parseLocalProjectZip(badYaml)).toThrow(ValidationError);

    const arrayYaml = zipSync({
      "bad/.spherse/project.yaml": strToU8("- a\n- b\n"),
    });
    expect(() => parseLocalProjectZip(arrayYaml)).toThrow(ValidationError);
  });

  it("enforces path conflicts, drive segments, compression whitelist, truncation, and zip-bomb limits", () => {
    const driveInner = zipSync({
      "proj/C:/evil.txt": strToU8("nope"),
      "proj/.spherse/project.yaml": strToU8("id: p1\nname: P1\ncreated: 1\n"),
    });
    expect(() => parseLocalProjectZip(driveInner)).toThrow(ValidationError);

    const conflict = zipSync({
      "proj/.spherse/project.yaml": strToU8("id: p1\nname: P1\ncreated: 1\n"),
      "proj/foo": strToU8("file"),
      "proj/foo/bar.txt": strToU8("nested"),
    });
    expect(() => parseLocalProjectZip(conflict)).toThrow(/path conflict/);

    const truncated = zipSync({
      "proj/.spherse/project.yaml": strToU8("id: p1\nname: P1\ncreated: 1\n"),
    });
    expect(() => parseLocalProjectZip(truncated.subarray(0, truncated.byteLength - 10))).toThrow(
      /truncated or corrupted/,
    );

    const badCompression = new Uint8Array(
      zipSync({ "proj/.spherse/project.yaml": [strToU8("id: p1\n"), { level: 0 }] }),
    );
    new DataView(badCompression.buffer, badCompression.byteOffset, badCompression.byteLength).setUint16(8, 12, true);
    expect(() => parseLocalProjectZip(badCompression)).toThrow(/unsupported zip compression method/);

    const bombBytes = zipSync({
      "proj/.spherse/project.yaml": strToU8("id: p1\nname: P1\ncreated: 1\n"),
      "proj/big.txt": [new Uint8Array(200 * 1024), { level: 9 }],
    });
    expect(() =>
      parseProjectZipArchive(bombBytes, SMALL_LIMITS, { label: "project" }),
    ).toThrow(/exceeds/);
  });
});

describe("sanitizeZipRootFolderName & exportProjectZip", () => {
  it("sanitizes unsafe characters, truncation boundaries, surrogate pairs, and Windows reserved names", () => {
    expect(sanitizeZipRootFolderName("我的世界 🪄")).toBe("我的世界 🪄");
    expect(sanitizeZipRootFolderName("a/b\\c:d*e?f")).toBe("a-b-c-d-e-f");
    expect(sanitizeZipRootFolderName("...hidden...")).toBe("hidden");
    expect(sanitizeZipRootFolderName("   ")).toBe("project");
    expect(sanitizeZipRootFolderName("CON")).toBe("project");
    expect(sanitizeZipRootFolderName("nul.txt")).toBe("project");
    const longWithEmoji = `${"a".repeat(79)}🪄extra`;
    const truncated = sanitizeZipRootFolderName(longWithEmoji);
    expect(Array.from(truncated)).toHaveLength(80);
    expect(truncated.endsWith("🪄")).toBe(true);
    const trailingSpacesAfterTruncate = `${"a".repeat(79)}   b`;
    expect(sanitizeZipRootFolderName(trailingSpacesAfterTruncate)).toBe("a".repeat(79));
  });

  it("identifies transient export temp files and skill staging dirs", () => {
    expect(isProjectExportSkippedEntry(".game.data.json.spdata.tmp", false)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/agents/a/sessions/s1/meta.json.spmeta.tmp", false)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/agents/a/sessions/s1/00000000.jsonl.sptrim.tmp", false)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/agents/a/memory/entries.jsonl.spmem.tmp", false)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/.tmp-skill-install-abc", true)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/.tmp-skill-backup-abc", true)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/agents/a/sessions/s1/00000000.jsonl", false)).toBe(false);
    expect(isProjectExportSkippedEntry(".spherse/agents/a/memory/entries.jsonl", false)).toBe(false);
  });

  it("packs FsPort recursively with sessions, memory, unicode, binary, empty dirs while skipping temp files", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spherse-zip-export-"));
    try {
      const fsPort = new NodeFsPort(tmpDir);
      await fsPort.mkdirp(".spherse/skills");
      await fsPort.mkdirp(".spherse/.tmp-skill-install-123");
      await fsPort.mkdirp(".spherse/agents/hero-123456/sessions/s1");
      await fsPort.mkdirp(".spherse/agents/hero-123456/memory");
      await fsPort.mkdirp("assets");
      await fsPort.writeFile(".spherse/.tmp-skill-install-123/SKILL.md", "tmp");
      await fsPort.writeFile(".spherse/project.yaml", "id: exp12345\nname: 导出测试\ncreated: 1\n");
      await fsPort.writeFile(
        ".spherse/agents/hero-123456/sessions/s1/meta.json",
        JSON.stringify({ formatVersion: 1, id: "s1" }),
      );
      await fsPort.writeFile(
        ".spherse/agents/hero-123456/sessions/s1/meta.json.spmeta.tmp",
        "temp-meta",
      );
      await fsPort.writeFile(
        ".spherse/agents/hero-123456/sessions/s1/00000000.jsonl",
        '{"seq":0,"type":"turn/start"}\n',
      );
      await fsPort.writeFile(".spherse/agents/hero-123456/memory/core.md", "Core facts");
      await fsPort.writeFile(".spherse/agents/hero-123456/memory/entries.jsonl", '{"op":"upsert"}\n');
      await fsPort.writeFile(".spherse/agents/hero-123456/memory/entries.jsonl.spmem.tmp", "tmp");
      await fsPort.writeFile("🪄 卡片.html", "<h1>Card</h1>");
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
      await fsPort.writeBinaryFile("assets/icon.png", pngBytes);
      await fsPort.mkdirp("empty-folder");

      const zipBytes = await exportProjectZip(fsPort, { rootFolderName: "导出测试" });
      const parsed = parseLocalProjectZip(zipBytes);

      expect(parsed.folderName).toBe("导出测试");
      expect(parsed.projectName).toBe("导出测试");
      expect(parsed.dirs).toContain(".spherse/skills");
      expect(parsed.dirs).toContain("empty-folder");
      const relPaths = parsed.files.map((f) => f.relPath).sort();
      expect(relPaths).toEqual([
        ".spherse/agents/hero-123456/memory/core.md",
        ".spherse/agents/hero-123456/memory/entries.jsonl",
        ".spherse/agents/hero-123456/sessions/s1/00000000.jsonl",
        ".spherse/agents/hero-123456/sessions/s1/meta.json",
        ".spherse/project.yaml",
        "assets/icon.png",
        "🪄 卡片.html",
      ]);
      const unpackedPng = parsed.files.find((f) => f.relPath === "assets/icon.png");
      expect([...unpackedPng!.data]).toEqual([...pngBytes]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects invalid rootFolderName in packFsPortToZip", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spherse-zip-invalid-root-"));
    try {
      const fsPort = new NodeFsPort(tmpDir);
      await expect(packFsPortToZip(fsPort, { rootFolderName: ".hidden" })).rejects.toThrow(ValidationError);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("does not emit ghost directory entries when a subdirectory vanishes concurrently during walk", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spherse-zip-vanish-"));
    try {
      const realPort = new NodeFsPort(tmpDir);
      await realPort.mkdirp(".spherse");
      await realPort.writeFile(".spherse/project.yaml", "id: v1\nname: Vanish\ncreated: 1\n");
      const proxyPort = Object.assign(Object.create(Object.getPrototypeOf(realPort)), realPort, {
        async readdir(relPath: string) {
          if (relPath === "") {
            const entries = await realPort.readdir("");
            return [...entries, { name: "vanished-dir", isDirectory: true }];
          }
          if (relPath === "vanished-dir") {
            const err = new Error("missing") as NodeJS.ErrnoException;
            err.code = "ENOENT";
            throw err;
          }
          return realPort.readdir(relPath);
        },
      });

      const zipBytes = await exportProjectZip(proxyPort, { rootFolderName: "Vanish" });
      const parsed = parseLocalProjectZip(zipBytes);
      expect(parsed.dirs).not.toContain("vanished-dir");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

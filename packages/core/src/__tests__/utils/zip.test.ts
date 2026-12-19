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

const TEST_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

function testCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc = TEST_CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildInfoZipUnicodePathExtra(unicodeName: string, rawNameCrc32: number): Uint8Array {
  const nameBytes = new TextEncoder().encode(unicodeName);
  const dataSize = 5 + nameBytes.byteLength;
  const out = new Uint8Array(4 + dataSize);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0x7075, true);
  view.setUint16(2, dataSize, true);
  out[4] = 1;
  view.setUint32(5, rawNameCrc32, true);
  out.set(nameBytes, 9);
  return out;
}

interface RawZipSpecEntry {
  readonly nameBytes: Uint8Array;
  readonly lfhNameBytes?: Uint8Array;
  readonly data?: Uint8Array;
  readonly lfhFlags?: number;
  readonly cdFlags?: number;
  readonly lfhExtra?: Uint8Array;
  readonly cdExtra?: Uint8Array;
  readonly cdLocalOffsetOverride?: number;
}

function buildRawStoredZip(
  entries: readonly RawZipSpecEntry[],
  options?: { reverseCdOrder?: boolean },
): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const data = entry.data ?? new Uint8Array(0);
    const lfhName = entry.lfhNameBytes ?? entry.nameBytes;
    const cdName = entry.nameBytes;
    const lfhExtra = entry.lfhExtra ?? new Uint8Array(0);
    const cdExtra = entry.cdExtra ?? new Uint8Array(0);
    const lfhFlags = entry.lfhFlags ?? 0;
    const cdFlags = entry.cdFlags ?? lfhFlags;
    const dataCrc = testCrc32(data);

    const lfh = new Uint8Array(30 + lfhName.byteLength + lfhExtra.byteLength + data.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, lfhFlags, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, dataCrc, true);
    lv.setUint32(18, data.byteLength, true);
    lv.setUint32(22, data.byteLength, true);
    lv.setUint16(26, lfhName.byteLength, true);
    lv.setUint16(28, lfhExtra.byteLength, true);
    lfh.set(lfhName, 30);
    lfh.set(lfhExtra, 30 + lfhName.byteLength);
    lfh.set(data, 30 + lfhName.byteLength + lfhExtra.byteLength);
    localParts.push(lfh);

    const cdh = new Uint8Array(46 + cdName.byteLength + cdExtra.byteLength);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 0x0314, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, cdFlags, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, dataCrc, true);
    cv.setUint32(20, data.byteLength, true);
    cv.setUint32(24, data.byteLength, true);
    cv.setUint16(28, cdName.byteLength, true);
    cv.setUint16(30, cdExtra.byteLength, true);
    cv.setUint32(42, entry.cdLocalOffsetOverride ?? localOffset, true);
    cdh.set(cdName, 46);
    cdh.set(cdExtra, 46 + cdName.byteLength);
    cdParts.push(cdh);

    localOffset += lfh.byteLength;
  }

  const orderedCdParts = options?.reverseCdOrder ? [...cdParts].reverse() : cdParts;
  const cdSize = orderedCdParts.reduce((sum, part) => sum + part.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, localOffset, true);

  const totalSize = localOffset + cdSize + eocd.byteLength;
  const out = new Uint8Array(totalSize);
  let offset = 0;
  for (const part of [...localParts, ...orderedCdParts, eocd]) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function inspectZipHeaderFlags(zipBytes: Uint8Array): Array<{
  name: string;
  cdBit11: boolean;
  lfhBit11: boolean;
}> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let eocdOffset = -1;
  for (let i = zipBytes.byteLength - 22; i >= Math.max(0, zipBytes.byteLength - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === zipBytes.byteLength) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error("missing EOCD");
  const count = view.getUint16(eocdOffset + 10, true);
  let pos = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const results: Array<{ name: string; cdBit11: boolean; lfhBit11: boolean }> = [];
  for (let i = 0; i < count; i += 1) {
    const cdFlags = view.getUint16(pos + 8, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const lfhOffset = view.getUint32(pos + 42, true);
    const lfhFlags = view.getUint16(lfhOffset + 6, true);
    const name = decoder.decode(zipBytes.subarray(pos + 46, pos + 46 + nameLen));
    results.push({
      name,
      cdBit11: (cdFlags & 0x0800) !== 0,
      lfhBit11: (lfhFlags & 0x0800) !== 0,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return results;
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
    "pkg/C:/drive.txt",
    "pkg/sub/C:/drive.txt",
    "pkg/C:",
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
    expect(isProjectExportSkippedEntry(".spherse/.tmp-skill-install-abc/SKILL.md", false)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/.tmp-skill-backup-abc", true)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/tmp", true)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/tmp/tool-outputs/s1/c1.txt", false)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/tmp/tool-outputs/s1/c1.txt", false, "template")).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/agents/a/sessions/s1/00000000.jsonl", false)).toBe(false);
    expect(isProjectExportSkippedEntry(".spherse/agents/a/sessions/s1/00000000.jsonl.corrupt-1700000000000", false)).toBe(true);
    expect(isProjectExportSkippedEntry(".spherse/agents/a/memory/entries.jsonl", false)).toBe(false);
    expect(isProjectExportSkippedEntry(".spherse/agents/a/memory/entries.jsonl.corrupt-1700000000000", false)).toBe(true);
    expect(isProjectExportSkippedEntry("notes/data.corrupt-sample.json", false)).toBe(false);
    expect(isProjectExportSkippedEntry(".spherse/agents/a/mcp.json", false, "full")).toBe(false);
  });

  it("excludes all user-generated runtime and credential paths in template mode while preserving static assets", () => {
    const excluded: Array<[string, boolean]> = [
      [".spherse/agents/a/sessions", true],
      [".spherse/agents/a/sessions/s1/meta.json", false],
      [".spherse/agents/a/sessions.migrating", true],
      [".spherse/agents/a/sessions.migrating/s1/meta.json", false],
      [".spherse/agents/a/sessions.db", false],
      [".spherse/agents/a/sessions.db-wal", false],
      [".spherse/agents/a/sessions.db-shm", false],
      [".spherse/agents/a/memory", true],
      [".spherse/agents/a/memory/core.md", false],
      [".spherse/agents/a/memory/entries.jsonl", false],
      [".spherse/agents/a/memory/entries.jsonl.corrupt-123", false],
      [".spherse/agents/a/memory/memory.db", false],
      [".spherse/agents/a/mcp.json", false],
      ["/.spherse/agents/a/mcp.json", false],
      [".Spherse\\Agents\\A\\MCP.JSON", false],
      ["././.spherse/agents/a/triggers/logs.jsonl", false],
      [".spherse/attachments", true],
      [".spherse/attachments/1700-abcd.png", false],
      [".spherse/generated-images", true],
      [".spherse/generated-images/20261212-ab12.png", false],
      [".spherse/data", true],
      [".spherse/data/cards/card.data.json", false],
    ];
    for (const [entryPath, isDir] of excluded) {
      expect(isProjectExportSkippedEntry(entryPath, isDir, "template"), entryPath).toBe(true);
    }

    const kept: Array<[string, boolean]> = [
      [".spherse/project.yaml", false],
      [".spherse/theme.css", false],
      [".spherse/skills/demo/SKILL.md", false],
      [".spherse/plugins/custom/manifest.json", false],
      [".spherse/agents/a/profile.md", false],
      [".spherse/agents/a/theme.css", false],
      [".spherse/agents/a/skills/local/SKILL.md", false],
      [".spherse/agents/a/assets/bg.png", false],
      [".spherse/agents/a/triggers/index.yml", false],
      [".agents/skills/shared/SKILL.md", false],
      ["AGENTS.md", false],
      ["notes/sessions/chapter1.md", false],
      ["memory/lore.md", false],
      ["mcp.json", false],
    ];
    for (const [entryPath, isDir] of kept) {
      expect(isProjectExportSkippedEntry(entryPath, isDir, "template"), entryPath).toBe(false);
    }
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

  it("exports template mode without sessions, memory, mcp credentials, trigger logs, attachments, generated images, or internal card data", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spherse-zip-template-"));
    try {
      const fsPort = new NodeFsPort(tmpDir);
      await fsPort.mkdirp(".spherse/skills/guide");
      await fsPort.mkdirp(".spherse/plugins/ext");
      await fsPort.mkdirp(".spherse/attachments");
      await fsPort.mkdirp(".spherse/generated-images");
      await fsPort.mkdirp(".spherse/data/cards");
      await fsPort.mkdirp(".agents/skills/compat");
      await fsPort.mkdirp(".spherse/agents/hero-123456/sessions/s1");
      await fsPort.mkdirp(".spherse/agents/hero-123456/sessions.migrating/s2");
      await fsPort.mkdirp(".spherse/agents/hero-123456/memory");
      await fsPort.mkdirp(".spherse/agents/hero-123456/triggers");
      await fsPort.mkdirp(".spherse/agents/hero-123456/skills/agent-skill");
      await fsPort.mkdirp(".spherse/agents/hero-123456/assets");

      await fsPort.writeFile(".spherse/project.yaml", "id: tpl12345\nname: 模板项目\ncreated: 1\n");
      await fsPort.writeFile(".spherse/theme.css", ":root { --accent: blue; }");
      await fsPort.writeFile(".spherse/skills/guide/SKILL.md", "---\nname: guide\ndescription: g\n---\n");
      await fsPort.writeFile(".spherse/plugins/ext/manifest.json", '{"name":"ext"}');
      await fsPort.writeFile(".agents/skills/compat/SKILL.md", "---\nname: compat\ndescription: c\n---\n");
      await fsPort.writeFile("AGENTS.md", "# Instructions");
      await fsPort.writeFile("index.html", "<h1>Welcome</h1>");
      await fsPort.writeFile(".spherse/agents/hero-123456/profile.md", "---\nname: Hero\n---\nHello");
      await fsPort.writeFile(".spherse/agents/hero-123456/theme.css", ".chat{}");
      await fsPort.writeFile(".spherse/agents/hero-123456/skills/agent-skill/SKILL.md", "---\nname: agent-skill\ndescription: a\n---\n");
      await fsPort.writeFile(".spherse/agents/hero-123456/assets/avatar.svg", "<svg/>");
      await fsPort.writeFile(".spherse/agents/hero-123456/triggers/index.yml", "- id: t1\n");

      await fsPort.writeFile(".spherse/agents/hero-123456/mcp.json", '{"servers":[{"id":"1","headers":{"Authorization":"Bearer secret"}}]}');
      await fsPort.writeFile(".spherse/agents/hero-123456/sessions/s1/meta.json", '{"id":"s1"}');
      await fsPort.writeFile(".spherse/agents/hero-123456/sessions/s1/00000000.jsonl", '{"seq":0}\n');
      await fsPort.writeFile(".spherse/agents/hero-123456/sessions.migrating/s2/meta.json", '{"id":"s2"}');
      await fsPort.writeFile(".spherse/agents/hero-123456/sessions.db", "legacy-db");
      await fsPort.writeFile(".spherse/agents/hero-123456/sessions.db-wal", "legacy-wal");
      await fsPort.writeFile(".spherse/agents/hero-123456/memory/core.md", "private core");
      await fsPort.writeFile(".spherse/agents/hero-123456/memory/entries.jsonl", '{"op":"upsert"}\n');
      await fsPort.writeFile(".spherse/agents/hero-123456/triggers/logs.jsonl", '{"triggerId":"t1"}\n');
      await fsPort.writeBinaryFile(".spherse/attachments/chat.png", new Uint8Array([1, 2, 3]));
      await fsPort.writeBinaryFile(".spherse/generated-images/gen.png", new Uint8Array([4, 5, 6]));
      await fsPort.writeFile(".spherse/data/cards/private.data.json", '{"secret":1}');

      const zipBytes = await exportProjectZip(fsPort, { rootFolderName: "模板项目", mode: "template" });
      const parsed = parseLocalProjectZip(zipBytes);

      expect(parsed.folderName).toBe("模板项目");
      expect(parsed.dirs).not.toContain(".spherse/attachments");
      expect(parsed.dirs).not.toContain(".spherse/generated-images");
      expect(parsed.dirs).not.toContain(".spherse/data");
      expect(parsed.dirs).not.toContain(".spherse/agents/hero-123456/sessions");
      expect(parsed.dirs).not.toContain(".spherse/agents/hero-123456/memory");
      expect(parsed.files.map((f) => f.relPath).sort()).toEqual([
        ".agents/skills/compat/SKILL.md",
        ".spherse/agents/hero-123456/assets/avatar.svg",
        ".spherse/agents/hero-123456/profile.md",
        ".spherse/agents/hero-123456/skills/agent-skill/SKILL.md",
        ".spherse/agents/hero-123456/theme.css",
        ".spherse/agents/hero-123456/triggers/index.yml",
        ".spherse/plugins/ext/manifest.json",
        ".spherse/project.yaml",
        ".spherse/skills/guide/SKILL.md",
        ".spherse/theme.css",
        "AGENTS.md",
        "index.html",
      ]);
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

  it("sets GPB UTF-8 bit 11 in both LFH and CDH for non-ASCII exported entries", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spherse-zip-utf8-flag-"));
    try {
      const fsPort = new NodeFsPort(tmpDir);
      await fsPort.mkdirp(".spherse");
      await fsPort.mkdirp("故事碎片");
      await fsPort.mkdirp("空目录");
      await fsPort.mkdirp("assets");
      await fsPort.writeFile(".spherse/project.yaml", "id: utf8flag\nname: 导出测试\ncreated: 1\n");
      await fsPort.writeFile("故事碎片/0001-隔窗的瞬时频率.md", "# 故事");
      await fsPort.writeFile("🪄 卡片.html", "<h1>Card</h1>");
      await fsPort.writeBinaryFile("assets/图标.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47]));

      const zipBytes = await exportProjectZip(fsPort, { rootFolderName: "导出测试" });
      const flags = inspectZipHeaderFlags(zipBytes);
      expect(flags.length).toBeGreaterThanOrEqual(6);
      for (const entry of flags) {
        expect(entry.cdBit11).toBe(true);
        expect(entry.lfhBit11).toBe(true);
      }

      const asciiRootZip = await exportProjectZip(fsPort, { rootFolderName: "ascii-root" });
      const asciiFlags = inspectZipHeaderFlags(asciiRootZip);
      const nonAsciiEntries = asciiFlags.filter((e) => Array.from(e.name).some((ch) => ch.charCodeAt(0) >= 0x80));
      expect(nonAsciiEntries.map((e) => e.name).sort()).toEqual([
        "ascii-root/assets/图标.png",
        "ascii-root/故事碎片/0001-隔窗的瞬时频率.md",
        "ascii-root/空目录/",
        "ascii-root/🪄 卡片.html",
      ]);
      for (const entry of nonAsciiEntries) {
        expect(entry.cdBit11).toBe(true);
        expect(entry.lfhBit11).toBe(true);
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("normalizes NFD root folder names to NFC before truncating", () => {
    const nfdName = `${"a".repeat(79)}e\u0301extra`;
    const sanitized = sanitizeZipRootFolderName(nfdName);
    expect(sanitized).toBe(`${"a".repeat(79)}é`);
    expect(sanitized).toBe(sanitized.normalize("NFC"));
  });
});

describe("cross-platform ZIP filename encoding and normalization", () => {
  it("decodes macOS-style UTF-8 filenames without bit 11 in both parseSingleRootZip and parseLocalProjectZip", () => {
    const macProjectZip = buildRawStoredZip([
      { nameBytes: strToU8("discrete-example-main/"), lfhFlags: 0, cdFlags: 0 },
      {
        nameBytes: strToU8("discrete-example-main/.spherse/project.yaml"),
        data: strToU8("id: mac01\nname: 离散样本\ncreated: 1\n"),
        lfhFlags: 0,
        cdFlags: 0,
      },
      { nameBytes: strToU8("discrete-example-main/故事碎片/"), lfhFlags: 0, cdFlags: 0 },
      {
        nameBytes: strToU8("discrete-example-main/故事碎片/0001-隔窗的瞬时频率.md"),
        data: strToU8("# 故事"),
        lfhFlags: 0,
        cdFlags: 0,
      },
      {
        nameBytes: strToU8("__MACOSX/discrete-example-main/故事碎片/._0001-隔窗的瞬时频率.md"),
        data: strToU8("appledouble"),
        lfhFlags: 0,
        cdFlags: 0,
      },
    ]);

    const parsedProject = parseLocalProjectZip(macProjectZip);
    expect(parsedProject.folderName).toBe("discrete-example-main");
    expect(parsedProject.projectName).toBe("离散样本");
    expect(parsedProject.dirs).toEqual(["故事碎片"]);
    expect(parsedProject.files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "故事碎片/0001-隔窗的瞬时频率.md",
    ]);

    const macSkillZip = buildRawStoredZip([
      { nameBytes: strToU8("中文技能/"), lfhFlags: 0, cdFlags: 0 },
      { nameBytes: strToU8("中文技能/SKILL.md"), data: strToU8("ok"), lfhFlags: 0, cdFlags: 0 },
      { nameBytes: strToU8("中文技能/参考资料/说明.md"), data: strToU8("doc"), lfhFlags: 0, cdFlags: 0 },
    ]);
    const parsedSkill = parseSingleRootZip(macSkillZip, SMALL_LIMITS, { label: "skill" });
    expect(parsedSkill.folderName).toBe("中文技能");
    expect(parsedSkill.files.map((f) => f.relPath).sort()).toEqual([
      "SKILL.md",
      "参考资料/说明.md",
    ]);
  });

  it("decodes Windows GBK/GB18030 filenames without bit 11 including 0x5c trail bytes and UTF-8-colliding GBK chars", () => {
    const winProjectZip = buildRawStoredZip([
      { nameBytes: hexToBytes("cfeec4bf2f"), lfhFlags: 0, cdFlags: 0 },
      {
        nameBytes: hexToBytes("cfeec4bf2f2e737068657273652f70726f6a6563742e79616d6c"),
        data: strToU8("id: win01\nname: 视窗项目\ncreated: 1\n"),
        lfhFlags: 0,
        cdFlags: 0,
      },
      {
        nameBytes: hexToBytes("cfeec4bf5cb9cacac2cbe9c6ac5c303030312db8f4b4b0b5c4cbb2cab1c6b5c2ca2e6d64"),
        data: strToU8("story"),
        lfhFlags: 0,
        cdFlags: 0,
      },
      {
        nameBytes: hexToBytes("cfeec4bf5c9c5ccbae5cb1cabcc72e6d64"),
        data: strToU8("shallow"),
        lfhFlags: 0,
        cdFlags: 0,
      },
    ]);

    const parsedProject = parseLocalProjectZip(winProjectZip);
    expect(parsedProject.folderName).toBe("项目");
    expect(parsedProject.projectName).toBe("视窗项目");
    expect(parsedProject.files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "故事碎片/0001-隔窗的瞬时频率.md",
      "淺水/笔记.md",
    ]);

    const flatGbkWithUtf8Collision = buildRawStoredZip([
      {
        nameBytes: strToU8(".spherse/project.yaml"),
        data: strToU8("id: win02\nname: FlatGBK\ncreated: 1\n"),
        lfhFlags: 0,
        cdFlags: 0,
      },
      {
        nameBytes: hexToBytes("b9cacac2cbe9c6ac2fb1cabcc72e6d64"),
        data: strToU8("notes"),
        lfhFlags: 0,
        cdFlags: 0,
      },
      {
        nameBytes: hexToBytes("c2a52e6d64"),
        data: strToU8("tower"),
        lfhFlags: 0,
        cdFlags: 0,
      },
    ]);
    const parsedFlat = parseLocalProjectZip(flatGbkWithUtf8Collision);
    expect(parsedFlat.files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "故事碎片/笔记.md",
      "楼.md",
    ]);

    const gbkSingleRoot = buildRawStoredZip([
      { nameBytes: hexToBytes("d6d0cec4cac0bde72fcac0bde7c9e8b6a82fbdc7c9ab2e6d64"), data: strToU8("role") },
      { nameBytes: hexToBytes("d6d0cec4cac0bde72f9c5c2e747874"), data: strToU8("5c-trail") },
    ]);
    const parsedSingle = parseSingleRootZip(gbkSingleRoot, SMALL_LIMITS, { label: "project" });
    expect(parsedSingle.folderName).toBe("中文世界");
    expect(parsedSingle.files.map((f) => f.relPath).sort()).toEqual([
      "世界设定/角色.md",
      "淺.txt",
    ]);
  });

  it("decodes standard UTF-8 bit 11 entries cleanly", () => {
    const utf8Bit11Zip = buildRawStoredZip([
      {
        nameBytes: strToU8("世界/.spherse/project.yaml"),
        data: strToU8("id: u11\nname: 标准世界\ncreated: 1\n"),
        lfhFlags: 0x0800,
        cdFlags: 0x0800,
      },
      {
        nameBytes: strToU8("世界/故事碎片/café.md"),
        data: strToU8("ok"),
        lfhFlags: 0x0800,
        cdFlags: 0x0800,
      },
    ]);
    const parsed = parseLocalProjectZip(utf8Bit11Zip);
    expect(parsed.folderName).toBe("世界");
    expect(parsed.files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "故事碎片/café.md",
    ]);
  });

  it("honors Info-ZIP 0x7075 Unicode Path extra field when CRC-32 matches, ignores mismatched CRC, and enforces path safety", () => {
    const placeholder = strToU8("world/____.md");
    const validExtra = buildInfoZipUnicodePathExtra("world/故事碎片/星海.md", testCrc32(placeholder));
    const badCrcPlaceholder = strToU8("world/fallback.md");
    const invalidExtra = buildInfoZipUnicodePathExtra("world/ignored.md", testCrc32(badCrcPlaceholder) ^ 1);

    const zipWith7075 = buildRawStoredZip([
      { nameBytes: strToU8("world/"), lfhFlags: 0, cdFlags: 0 },
      { nameBytes: placeholder, data: strToU8("stars"), cdExtra: validExtra },
      { nameBytes: badCrcPlaceholder, data: strToU8("keep"), lfhExtra: invalidExtra },
    ]);
    const parsed = parseSingleRootZip(zipWith7075, SMALL_LIMITS, { label: "project" });
    expect(parsed.files.map((f) => f.relPath).sort()).toEqual([
      "fallback.md",
      "故事碎片/星海.md",
    ]);

    const safeHeader = strToU8("world/safe.txt");
    const evilExtra = buildInfoZipUnicodePathExtra("world/../../evil.txt", testCrc32(safeHeader));
    const traversalZip = buildRawStoredZip([
      { nameBytes: safeHeader, data: strToU8("evil"), cdExtra: evilExtra },
    ]);
    expect(() => parseSingleRootZip(traversalZip, SMALL_LIMITS, { label: "project" })).toThrow(
      /zip entry escapes extraction directory/,
    );
  });

  it("falls back to windows-1252 for Western European legacy entries, preserves mixed-encoding business files, and ignores __MACOSX in archive vote", () => {
    const latin1Name = new Uint8Array([
      ...strToU8("world/caf"),
      0xe9,
      ...strToU8(".md"),
    ]);
    const pureLatinZip = buildRawStoredZip([
      { nameBytes: strToU8("world/.spherse/project.yaml"), data: strToU8("id: w0\nname: Cafe\ncreated: 1\n") },
      { nameBytes: latin1Name, data: strToU8("coffee") },
    ]);
    expect(parseLocalProjectZip(pureLatinZip).files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "café.md",
    ]);

    const mixedBusinessZip = buildRawStoredZip([
      { nameBytes: strToU8("world/.spherse/project.yaml"), data: strToU8("id: w1\nname: Mixed\ncreated: 1\n") },
      { nameBytes: latin1Name, data: strToU8("coffee") },
      { nameBytes: strToU8("world/故事.md"), data: strToU8("utf8-story") },
      { nameBytes: hexToBytes("776f726c642fb1cabcc72e6d64"), data: strToU8("gbk-note") },
    ]);
    expect(parseLocalProjectZip(mixedBusinessZip).files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "café.md",
      "故事.md",
      "笔记.md",
    ]);

    const gbkWithMacOsxUtf8Junk = buildRawStoredZip([
      { nameBytes: strToU8(".spherse/project.yaml"), data: strToU8("id: w2\nname: GBKMac\ncreated: 1\n") },
      { nameBytes: hexToBytes("b9cacac2cbe9c6ac2fb1cabcc72e6d64"), data: strToU8("notes") },
      { nameBytes: hexToBytes("c2a52e6d64"), data: strToU8("tower") },
      { nameBytes: strToU8("__MACOSX/._故事碎片.md"), data: strToU8("junk") },
    ]);
    expect(parseLocalProjectZip(gbkWithMacOsxUtf8Junk).files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "故事碎片/笔记.md",
      "楼.md",
    ]);
  });

  it("handles 0x7075 after other extra fields, ignores unsupported version or truncated extra fields, and preserves UTF-8 BOM", () => {
    const timestampExtra = new Uint8Array([0x55, 0x54, 0x05, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]);
    const placeholder = strToU8("world/____.md");
    const unicodeExtra = buildInfoZipUnicodePathExtra("world/星辰.md", testCrc32(placeholder));
    const combinedExtra = new Uint8Array(timestampExtra.byteLength + unicodeExtra.byteLength);
    combinedExtra.set(timestampExtra, 0);
    combinedExtra.set(unicodeExtra, timestampExtra.byteLength);

    const v2Placeholder = strToU8("world/keep-v2.md");
    const v2Extra = buildInfoZipUnicodePathExtra("world/wrong-v2.md", testCrc32(v2Placeholder));
    v2Extra[4] = 2;

    const truncPlaceholder = strToU8("world/keep-trunc.md");
    const truncatedExtra = new Uint8Array([0x75, 0x70, 0x20, 0x00, 0x01, 0x00]);

    const bomNameBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8("bom-note.md")]);

    const zip = buildRawStoredZip([
      { nameBytes: strToU8("world/.spherse/project.yaml"), data: strToU8("id: ex1\nname: Ex\ncreated: 1\n") },
      { nameBytes: placeholder, data: strToU8("stars"), cdExtra: combinedExtra },
      { nameBytes: v2Placeholder, data: strToU8("v2"), cdExtra: v2Extra },
      { nameBytes: truncPlaceholder, data: strToU8("trunc"), cdExtra: truncatedExtra },
      {
        nameBytes: new Uint8Array([...strToU8("world/"), ...bomNameBytes]),
        data: strToU8("bom"),
        lfhFlags: 0x0800,
        cdFlags: 0x0800,
      },
    ]);

    const parsed = parseLocalProjectZip(zip);
    expect(parsed.files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "keep-trunc.md",
      "keep-v2.md",
      "星辰.md",
      "\ufeffbom-note.md",
    ]);
  });

  it("aligns out-of-order CDH entries by localHeaderOffset and degrades gracefully on mis-set bit 11", () => {
    const reversedCdZip = buildRawStoredZip(
      [
        {
          nameBytes: strToU8("world/.spherse/project.yaml"),
          data: strToU8("id: rev1\nname: Reversed\ncreated: 1\n"),
        },
        { nameBytes: strToU8("world/故事/第一章.md"), data: strToU8("ch1") },
        { nameBytes: strToU8("world/故事/第二章.md"), data: strToU8("ch2") },
      ],
      { reverseCdOrder: true },
    );

    const parsedReversed = parseLocalProjectZip(reversedCdZip);
    expect(
      parsedReversed.files
        .map((f) => [f.relPath, new TextDecoder("utf-8").decode(f.data)])
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ).toEqual([
      [".spherse/project.yaml", "id: rev1\nname: Reversed\ncreated: 1\n"],
      ["故事/第一章.md", "ch1"],
      ["故事/第二章.md", "ch2"],
    ]);

    const misFlaggedGbkZip = buildRawStoredZip([
      {
        nameBytes: hexToBytes("cfeec4bf2f2e737068657273652f70726f6a6563742e79616d6c"),
        data: strToU8("id: mis1\nname: MisFlag\ncreated: 1\n"),
        lfhFlags: 0x0800,
        cdFlags: 0x0800,
      },
      {
        nameBytes: hexToBytes("cfeec4bf2fb9cacac2cbe9c6ac2fb1cabcc72e6d64"),
        data: strToU8("gbk-body"),
        lfhFlags: 0x0800,
        cdFlags: 0x0800,
      },
    ]);
    const parsedMisFlagged = parseLocalProjectZip(misFlaggedGbkZip);
    expect(parsedMisFlagged.folderName).toBe("项目");
    expect(parsedMisFlagged.files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "故事碎片/笔记.md",
    ]);
  });

  it("rejects duplicate or overlapping LFH offsets in Central Directory", () => {
    const duplicateOffsetZip = buildRawStoredZip([
      { nameBytes: strToU8("world/a.txt"), data: strToU8("a") },
      { nameBytes: strToU8("world/a.txt"), data: strToU8("b"), cdLocalOffsetOverride: 0 },
    ]);
    expect(() => parseSingleRootZip(duplicateOffsetZip, SMALL_LIMITS, { label: "project" })).toThrow(
      /truncated or corrupted/,
    );

    const overlappingOffsetZip = buildRawStoredZip([
      { nameBytes: strToU8("world/a.txt"), data: strToU8("a") },
      { nameBytes: strToU8("world/b.txt"), data: strToU8("b"), cdLocalOffsetOverride: 10 },
    ]);
    expect(() => parseSingleRootZip(overlappingOffsetZip, SMALL_LIMITS, { label: "project" })).toThrow(
      /truncated or corrupted/,
    );
  });

  it("normalizes macOS NFD filenames to NFC and rejects NFD/NFC duplicate path conflicts", () => {
    const nfdFolder = "cafe\u0301";
    const nfdHangul = "\u1112\u1161\u11ab\u1100\u1173\u11af.md";
    const nfdZip = buildRawStoredZip([
      {
        nameBytes: strToU8(`${nfdFolder}/.spherse/project.yaml`),
        data: strToU8("id: nfd1\nname: NFD\ncreated: 1\n"),
        lfhFlags: 0,
        cdFlags: 0,
      },
      {
        nameBytes: strToU8(`${nfdFolder}/${nfdHangul}`),
        data: strToU8("hangul"),
        lfhFlags: 0,
        cdFlags: 0,
      },
      {
        nameBytes: strToU8(`${nfdFolder}/re\u0301sume\u0301.md`),
        data: strToU8("cv"),
        lfhFlags: 0x0800,
        cdFlags: 0x0800,
      },
    ]);

    const parsed = parseLocalProjectZip(nfdZip);
    expect(parsed.folderName).toBe("café");
    expect(parsed.files.map((f) => f.relPath).sort()).toEqual([
      ".spherse/project.yaml",
      "résumé.md",
      "한글.md",
    ]);
    for (const file of parsed.files) {
      expect(file.relPath).toBe(file.relPath.normalize("NFC"));
    }

    const collisionZip = buildRawStoredZip([
      { nameBytes: strToU8("world/cafe\u0301.md"), data: strToU8("nfd") },
      { nameBytes: strToU8("world/caf\u00e9.md"), data: strToU8("nfc") },
    ]);
    expect(() => parseSingleRootZip(collisionZip, SMALL_LIMITS, { label: "project" })).toThrow(/path conflict/);
  });

  it("rejects archives with mismatched LFH and CDH filenames", () => {
    const tampered = buildRawStoredZip([
      {
        nameBytes: strToU8("world/good.txt"),
        lfhNameBytes: strToU8("world/evil.txt"),
        data: strToU8("x"),
      },
    ]);
    expect(() => parseSingleRootZip(tampered, SMALL_LIMITS, { label: "project" })).toThrow(
      /truncated or corrupted/,
    );
  });
});

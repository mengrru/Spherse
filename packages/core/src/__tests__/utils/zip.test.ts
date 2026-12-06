import { describe, expect, it } from "vitest";
import { strToU8, Zip, ZipDeflate, zipSync } from "fflate";
import { ValidationError } from "../../errors.js";
import {
  parseSingleRootZip,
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

import { describe, expect, it } from "vitest";
import { decodePreviewRelPath, parseByteRange } from "../sandbox/opfs-preview.js";

describe("opfs-preview helpers", () => {
  it("decodes preview paths, strips legacy __auth and __ticket prefixes, and rejects malformed encoding", () => {
    expect(decodePreviewRelPath("cards/demo.html")).toBe("cards/demo.html");
    expect(decodePreviewRelPath("__auth/tok123/cards/demo.html")).toBe("cards/demo.html");
    expect(decodePreviewRelPath("__ticket/tkt123/cards/demo.html")).toBe("cards/demo.html");
    expect(decodePreviewRelPath("%E0%A4%A")).toBeNull();
    expect(decodePreviewRelPath("__auth/tok/__auth/nested/a.html")).toBeNull();
  });

  it("parses byte ranges safely", () => {
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=200-300", 100)).toBeNull();
  });
});

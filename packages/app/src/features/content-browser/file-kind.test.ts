import { describe, expect, it } from "vitest";
import { classifyFileKind } from "./file-kind";

describe("classifyFileKind", () => {
  it("classifies markdown extensions", () => {
    expect(classifyFileKind("readme.md")).toEqual({ isMarkdown: true, isHtml: false, isImage: false, isVideo: false });
    expect(classifyFileKind("readme.markdown")).toEqual({ isMarkdown: true, isHtml: false, isImage: false, isVideo: false });
    expect(classifyFileKind(".agents.md")).toEqual({ isMarkdown: true, isHtml: false, isImage: false, isVideo: false });
    expect(classifyFileKind("a/b.agents.md")).toEqual({ isMarkdown: true, isHtml: false, isImage: false, isVideo: false });
  });

  it("classifies html extensions", () => {
    expect(classifyFileKind("page.html")).toEqual({ isMarkdown: false, isHtml: true, isImage: false, isVideo: false });
    expect(classifyFileKind("page.htm")).toEqual({ isMarkdown: false, isHtml: true, isImage: false, isVideo: false });
  });

  it("classifies image extensions including ico", () => {
    expect(classifyFileKind("pic.png")).toEqual({ isMarkdown: false, isHtml: false, isImage: true, isVideo: false });
    expect(classifyFileKind("a/b/c.JPG")).toEqual({ isMarkdown: false, isHtml: false, isImage: true, isVideo: false });
    expect(classifyFileKind("favicon.ico")).toEqual({ isMarkdown: false, isHtml: false, isImage: true, isVideo: false });
    expect(classifyFileKind("logo.webp")).toEqual({ isMarkdown: false, isHtml: false, isImage: true, isVideo: false });
  });

  it("classifies all supported video extensions case-insensitively", () => {
    for (const filePath of [
      "demo.webm",
      "clips/demo.MP4",
      "nested\\clip.m4v",
      "screen.mov",
      "clip.ogv",
      "legacy.avi",
      "archive.MKV",
    ]) {
      expect(classifyFileKind(filePath)).toEqual({
        isMarkdown: false,
        isHtml: false,
        isImage: false,
        isVideo: true,
      });
    }
  });

  it("treats unknown extensions, dotfiles, extensionless files, and dotted directories as other", () => {
    for (const filePath of [
      "archive.zip",
      "doc.pdf",
      "audio.ogg",
      "Makefile",
      ".gitignore",
      "LICENSE",
      "mp4",
      ".webm",
      "dir.mp4/readme",
      "dir.md\\readme",
    ]) {
      expect(classifyFileKind(filePath)).toEqual({
        isMarkdown: false,
        isHtml: false,
        isImage: false,
        isVideo: false,
      });
    }
  });
});

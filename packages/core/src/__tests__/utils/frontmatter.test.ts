import { describe, expect, it } from "vitest";
import {
  parseFrontmatter,
  stringifyFrontmatter,
} from "../../utils/frontmatter.js";

describe("frontmatter", () => {
  describe("parseFrontmatter", () => {
    it("parses standard YAML frontmatter and preserves content", () => {
      const raw = "---\nname: World Builder\ntools:\n  - read_file\n---\n\nHello world.\n";
      const result = parseFrontmatter(raw);
      expect(result.data).toEqual({
        name: "World Builder",
        tools: ["read_file"],
      });
      expect(result.content).toBe("\nHello world.\n");
    });

    it("strips UTF-8 BOM and handles CRLF line endings", () => {
      const raw = "\uFEFF---\r\nname: Test\r\nalias: 小明\r\n---\r\n\r\nBody\r\n";
      const result = parseFrontmatter(raw);
      expect(result.data).toEqual({ name: "Test", alias: "小明" });
      expect(result.content).toBe("\r\nBody\r\n");
    });

    it("handles empty frontmatter blocks (0-line and whitespace-only)", () => {
      expect(parseFrontmatter("---\n---\nbody")).toEqual({ data: {}, content: "body" });
      expect(parseFrontmatter("---\n\n---\nbody")).toEqual({ data: {}, content: "body" });
      expect(parseFrontmatter("---   \r\n---   \r\nbody")).toEqual({ data: {}, content: "body" });
    });

    it("handles closing delimiter at EOF without trailing newline", () => {
      expect(parseFrontmatter("---\nname: eof\n---")).toEqual({
        data: { name: "eof" },
        content: "",
      });
    });

    it("returns empty data and original content when no frontmatter exists", () => {
      expect(parseFrontmatter("plain markdown\n---\nstill body")).toEqual({
        data: {},
        content: "plain markdown\n---\nstill body",
      });
      expect(parseFrontmatter("---\nunclosed: true\nno end")).toEqual({
        data: {},
        content: "---\nunclosed: true\nno end",
      });
    });

    it("does not misinterpret horizontal rules in body as closing delimiter", () => {
      const raw = "---\nname: Test\n---\n\nSection 1\n---\nSection 2\n";
      const result = parseFrontmatter(raw);
      expect(result.data).toEqual({ name: "Test" });
      expect(result.content).toBe("\nSection 1\n---\nSection 2\n");
    });

    it("returns empty object when YAML root is not a plain object", () => {
      expect(parseFrontmatter("---\n- item1\n- item2\n---\nbody")).toEqual({
        data: {},
        content: "body",
      });
      expect(parseFrontmatter("---\njust a string\n---\nbody")).toEqual({
        data: {},
        content: "body",
      });
    });

    it("throws on malformed YAML syntax", () => {
      expect(() => parseFrontmatter("---\nname: [unclosed\n---\nbody")).toThrow();
    });
  });

  describe("stringifyFrontmatter", () => {
    it("serializes frontmatter and body with trailing newline", () => {
      const out = stringifyFrontmatter("hello", { name: "foo" });
      expect(out).toBe("---\nname: foo\n---\nhello\n");
    });

    it("preserves leading newline in body and does not double trailing newline", () => {
      const out = stringifyFrontmatter("\nhello\n", { name: "foo" });
      expect(out).toBe("---\nname: foo\n---\n\nhello\n");
    });

    it("strips undefined keys and omits delimiter block when empty", () => {
      expect(stringifyFrontmatter("hello", {})).toBe("hello\n");
      expect(stringifyFrontmatter("hello", { a: undefined, b: { c: undefined } })).toBe(
        "---\nb: {}\n---\nhello\n",
      );
      expect(stringifyFrontmatter("hello", { a: undefined })).toBe("hello\n");
      expect(stringifyFrontmatter("", {})).toBe("");
    });

    it("does not line-wrap long values at 80 columns", () => {
      const longDesc = "A".repeat(120);
      const out = stringifyFrontmatter("body\n", { description: longDesc });
      expect(out).toContain(`description: ${longDesc}\n`);
    });

    it("round-trips cleanly through parseFrontmatter", () => {
      const data = {
        id: "agent-1",
        name: "测试助手",
        tools: ["read_file", "write_file"],
        timePerception: { enabled: true, mode: "full" },
      };
      const body = "\nYou are helpful.\n";
      const serialized = stringifyFrontmatter(body, data);
      const parsed = parseFrontmatter(serialized);
      expect(parsed.data).toEqual(data);
      expect(parsed.content).toBe(body);
    });
  });
});

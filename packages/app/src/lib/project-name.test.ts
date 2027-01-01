import { describe, expect, it } from "vitest";
import { MAX_PROJECT_NAME_LENGTH } from "@spherse/contracts";
import { normalizeProjectName } from "@spherse/core";
import { projectNameInitial, validateProjectName } from "./project-name";

describe("validateProjectName", () => {
  it("matches @spherse/core normalizeProjectName across valid and invalid inputs", () => {
    const cases = [
      "My Space",
      "  Trimmed Space  ",
      "e\u0301space",
      "🚀".repeat(MAX_PROJECT_NAME_LENGTH),
      "🚀".repeat(MAX_PROJECT_NAME_LENGTH + 1),
      "",
      "   ",
      "hello\nworld",
      "hello\tworld",
      "hello\u007fworld",
      "中文空间名称",
    ];

    for (const input of cases) {
      const clientResult = validateProjectName(input);
      let coreOk = false;
      let coreValue: string | undefined;
      try {
        coreValue = normalizeProjectName(input);
        coreOk = true;
      } catch {
        coreOk = false;
      }
      expect(clientResult.ok, `parity mismatch for ${JSON.stringify(input)}`).toBe(coreOk);
      if (clientResult.ok) {
        expect(clientResult.value).toBe(coreValue);
      }
    }
  });

  it("classifies empty, too_long, and invalid_chars errors", () => {
    expect(validateProjectName("   ")).toEqual({ ok: false, error: "empty", length: 0 });
    expect(validateProjectName("a\nb")).toEqual({ ok: false, error: "invalid_chars", length: 3 });
    expect(validateProjectName("星".repeat(65))).toEqual({ ok: false, error: "too_long", length: 65 });
  });
});

describe("projectNameInitial", () => {
  it("extracts full Unicode code points without splitting emoji surrogate pairs", () => {
    expect(projectNameInitial("alpha")).toBe("A");
    expect(projectNameInitial("🚀 World")).toBe("🚀");
    expect(projectNameInitial("中文空间")).toBe("中");
    expect(projectNameInitial("")).toBe("");
  });
});

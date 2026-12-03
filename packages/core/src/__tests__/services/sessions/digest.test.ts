import { describe, it, expect } from "vitest";
import { wrapDigestContent } from "../../../services/sessions/digest.js";

describe("wrapDigestContent", () => {
  it("wraps plain text in compaction-digest tags", () => {
    const wrapped = wrapDigestContent("[user]: hello");
    expect(wrapped).toContain("<compaction-digest");
    expect(wrapped).toContain("</compaction-digest>");
    expect(wrapped).toContain("[user]: hello");
  });

  it("includes covers range hint", () => {
    const wrapped = wrapDigestContent("body", "1..42");
    expect(wrapped).toContain('covers="1..42"');
  });

  it("handles empty content", () => {
    const wrapped = wrapDigestContent("");
    expect(wrapped).toContain("<compaction-digest");
    expect(wrapped).toContain("</compaction-digest>");
  });
});

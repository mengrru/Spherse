import { describe, expect, it } from "vitest";
import { parsePreviewTicketResponse } from "../index.js";

describe("preview contracts", () => {
  it("accepts a valid preview ticket response", () => {
    const parsed = parsePreviewTicketResponse({
      ticket: "abc123_def456",
      expiresAt: 1_800_000_000_000,
    });
    expect(parsed).toEqual({
      ticket: "abc123_def456",
      expiresAt: 1_800_000_000_000,
    });
  });

  it("rejects empty ticket or missing expiresAt", () => {
    expect(() => parsePreviewTicketResponse({ ticket: "", expiresAt: 123 })).toThrow();
    expect(() => parsePreviewTicketResponse({ ticket: "abc" })).toThrow();
    expect(() => parsePreviewTicketResponse({ ticket: "abc", expiresAt: "123" })).toThrow();
  });
});

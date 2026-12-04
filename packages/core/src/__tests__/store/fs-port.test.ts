import { describe, expect, it } from "vitest";
import { isMissingFileError } from "../../store/fs-port.js";

describe("isMissingFileError", () => {
  it("recognizes the Node and the DOM flavors of a missing file", () => {
    expect(isMissingFileError(Object.assign(new Error("ENOENT"), { code: "ENOENT" }))).toBe(true);
    expect(isMissingFileError(new DOMException("missing", "NotFoundError"))).toBe(true);
    expect(isMissingFileError(Object.assign(new Error("EISDIR"), { code: "EISDIR" }))).toBe(false);
    expect(isMissingFileError(new DOMException("type", "TypeMismatchError"))).toBe(false);
    expect(isMissingFileError(null)).toBe(false);
    expect(isMissingFileError("ENOENT")).toBe(false);
  });
});

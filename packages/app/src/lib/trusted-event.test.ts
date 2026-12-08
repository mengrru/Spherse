import { describe, expect, it } from "vitest";
import { isTrustedUserEvent } from "./trusted-event";

describe("isTrustedUserEvent", () => {
  it("returns true only when nativeEvent.isTrusted is strictly true", () => {
    expect(isTrustedUserEvent({ nativeEvent: { isTrusted: true } })).toBe(true);
    expect(isTrustedUserEvent({ nativeEvent: { isTrusted: false } })).toBe(false);
    expect(isTrustedUserEvent({ nativeEvent: {} })).toBe(false);
  });
});

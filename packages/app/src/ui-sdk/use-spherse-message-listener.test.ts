import { describe, expect, it } from "vitest";
import { isAllowedSdkOrigin } from "./use-spherse-message-listener";
import {
  isRegisteredSdkIframe,
  registerSdkIframe,
  unregisterSdkIframe,
} from "./iframe-registry";

describe("isAllowedSdkOrigin", () => {
  it("allows only 'null' origin when no cross-origin sandbox is active (opaque mode)", () => {
    expect(isAllowedSdkOrigin("null", null)).toBe(true);
    expect(isAllowedSdkOrigin("http://localhost:5173", null)).toBe(false);
    expect(isAllowedSdkOrigin("http://localhost:53972", null)).toBe(false);
    expect(isAllowedSdkOrigin("https://evil.example", null)).toBe(false);
  });

  it("allows only the exact sandbox origin when Browser sandbox origin is active", () => {
    const sandbox = "https://sandbox.spherse.org";
    expect(isAllowedSdkOrigin(sandbox, sandbox)).toBe(true);
    expect(isAllowedSdkOrigin("null", sandbox)).toBe(false);
    expect(isAllowedSdkOrigin("https://b.spherse.org", sandbox)).toBe(false);
    expect(isAllowedSdkOrigin("https://evil.example", sandbox)).toBe(false);
  });
});

describe("SdkIframeRegistry", () => {
  it("tracks registered iframe sources per project and unregisters cleanly", () => {
    const sourceA = {} as MessageEventSource;
    const sourceB = {} as MessageEventSource;
    expect(isRegisteredSdkIframe(sourceA, "p1")).toBe(false);

    registerSdkIframe(sourceA, { projectId: "p1", baseDir: "cards/" });
    expect(isRegisteredSdkIframe(sourceA, "p1")).toBe(true);
    expect(isRegisteredSdkIframe(sourceA, "p2")).toBe(false);
    expect(isRegisteredSdkIframe(sourceB, "p1")).toBe(false);

    unregisterSdkIframe(sourceA);
    expect(isRegisteredSdkIframe(sourceA, "p1")).toBe(false);
  });
});

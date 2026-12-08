import { describe, expect, it, vi } from "vitest";
import { resolveSandboxConfig } from "../sandbox/config.js";

describe("resolveSandboxConfig", () => {
  it("uses explicit VITE_SANDBOX_ORIGIN when distinct from host origin", () => {
    const cfg = resolveSandboxConfig({
      configuredOrigin: "https://sandbox.spherse.org",
      currentLocation: {
        origin: "https://b.spherse.org",
        protocol: "https:",
        hostname: "b.spherse.org",
        port: "",
      },
    });
    expect(cfg).toEqual({
      sandboxOrigin: "https://sandbox.spherse.org",
      sandboxBaseUrl: "https://sandbox.spherse.org/",
    });
  });

  it("rejects same-origin VITE_SANDBOX_ORIGIN and degrades to null", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const cfg = resolveSandboxConfig({
        configuredOrigin: "https://b.spherse.org/sandbox/",
        currentLocation: {
          origin: "https://b.spherse.org",
          protocol: "https:",
          hostname: "b.spherse.org",
          port: "",
        },
      });
      expect(cfg).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it("auto-derives opposite loopback host in local dev/preview", () => {
    const fromLocalhost = resolveSandboxConfig({
      configuredOrigin: "",
      currentLocation: {
        origin: "http://localhost:5199",
        protocol: "http:",
        hostname: "localhost",
        port: "5199",
      },
      baseUrl: "/",
    });
    expect(fromLocalhost).toEqual({
      sandboxOrigin: "http://127.0.0.1:5199",
      sandboxBaseUrl: "http://127.0.0.1:5199/sandbox/",
    });

    const from127 = resolveSandboxConfig({
      configuredOrigin: "",
      currentLocation: {
        origin: "http://127.0.0.1:5199",
        protocol: "http:",
        hostname: "127.0.0.1",
        port: "5199",
      },
      baseUrl: "/dev/browser/",
    });
    expect(from127).toEqual({
      sandboxOrigin: "http://localhost:5199",
      sandboxBaseUrl: "http://localhost:5199/dev/browser/sandbox/",
    });
  });

  it("returns null on non-loopback hosts without explicit sandbox origin", () => {
    const cfg = resolveSandboxConfig({
      configuredOrigin: "",
      currentLocation: {
        origin: "https://b.spherse.org",
        protocol: "https:",
        hostname: "b.spherse.org",
        port: "",
      },
    });
    expect(cfg).toBeNull();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAllowedExternalUrl, isLoopbackUrl, openExternalUrl } from "./open-external-url";
import { useBrowserStore } from "./store";

describe("isLoopbackUrl", () => {
  it("matches localhost with and without ports/paths", () => {
    expect(isLoopbackUrl("http://localhost:3000")).toBe(true);
    expect(isLoopbackUrl("http://localhost:3000/dashboard?x=1")).toBe(true);
    expect(isLoopbackUrl("http://localhost")).toBe(true);
    expect(isLoopbackUrl("https://localhost:443/")).toBe(true);
  });

  it("matches 127.0.0.1 and ::1", () => {
    expect(isLoopbackUrl("http://127.0.0.1:8080")).toBe(true);
    expect(isLoopbackUrl("http://[::1]:3000")).toBe(true);
  });

  it("rejects private LAN and public hosts", () => {
    expect(isLoopbackUrl("http://192.168.1.10:3000")).toBe(false);
    expect(isLoopbackUrl("http://10.0.0.2:3000")).toBe(false);
    expect(isLoopbackUrl("https://example.com")).toBe(false);
    expect(isLoopbackUrl("https://my.local.test")).toBe(false);
  });

  it("rejects malformed input", () => {
    expect(isLoopbackUrl("not a url")).toBe(false);
    expect(isLoopbackUrl("")).toBe(false);
    expect(isLoopbackUrl("/relative/path")).toBe(false);
    expect(isLoopbackUrl("file://localhost/etc/passwd")).toBe(false);
    expect(isLoopbackUrl("ws://localhost:3000")).toBe(false);
  });

  it("rejects all loopback aliases matching excluded origin ports", () => {
    const excluded = ["http://localhost:53972", "http://localhost:5173"];
    expect(isLoopbackUrl("http://localhost:53972/api", excluded)).toBe(false);
    expect(isLoopbackUrl("http://127.0.0.1:53972/api", excluded)).toBe(false);
    expect(isLoopbackUrl("http://[::1]:53972/api", excluded)).toBe(false);
    expect(isLoopbackUrl("http://127.0.0.1:5173/", excluded)).toBe(false);
    expect(isLoopbackUrl("http://localhost:3000/", excluded)).toBe(true);
  });
});

describe("openExternalUrl", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { innerWidth: 1920, innerHeight: 1080 });
    vi.stubGlobal("innerWidth", 1920);
    vi.stubGlobal("innerHeight", 1080);
    useBrowserStore.setState({ byProject: {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("routes loopback urls to the in-app browser float on wide desktop", () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const navigate = vi.fn();
    openExternalUrl("http://localhost:3000", {
      projectId: "proj-1",
      featureEnv: { surface: "desktop", viewport: "wide", pointer: "fine" },
      navigate,
      openExternal,
    });
    expect(useBrowserStore.getState().byProject["proj-1"]?.["http://localhost:3000"]).toBeDefined();
    expect(navigate).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("routes loopback urls to the full browser page on narrow desktop", () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const navigate = vi.fn();
    openExternalUrl("http://localhost:3000/app", {
      projectId: "proj-1",
      featureEnv: { surface: "desktop", viewport: "narrow", pointer: "fine" },
      navigate,
      openExternal,
    });
    expect(navigate).toHaveBeenCalledWith(
      "/project/proj-1/browser?url=http%3A%2F%2Flocalhost%3A3000%2Fapp",
    );
    expect(useBrowserStore.getState().byProject["proj-1"]).toBeUndefined();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("falls back to openExternal for loopback urls on web and browser surfaces", () => {
    for (const surface of ["web", "browser"] as const) {
      const openExternal = vi.fn().mockResolvedValue(undefined);
      const navigate = vi.fn();
      openExternalUrl("http://localhost:3000", {
        projectId: "proj-1",
        featureEnv: { surface, viewport: "wide", pointer: "fine" },
        navigate,
        openExternal,
      });
      expect(openExternal).toHaveBeenCalledWith("http://localhost:3000");
      expect(navigate).not.toHaveBeenCalled();
    }
  });

  it("falls back to openExternal for non-loopback urls", () => {
    const openExternal = vi.fn().mockResolvedValue(undefined);
    const navigate = vi.fn();
    openExternalUrl("https://example.com", {
      projectId: "proj-1",
      featureEnv: { surface: "desktop", viewport: "wide", pointer: "fine" },
      navigate,
      openExternal,
    });
    expect(openExternal).toHaveBeenCalledWith("https://example.com");
    expect(navigate).not.toHaveBeenCalled();
    expect(useBrowserStore.getState().byProject["proj-1"]).toBeUndefined();
  });

  it("rejects non-whitelisted protocols such as javascript:, file:, and data:", () => {
    expect(isAllowedExternalUrl("https://example.com")).toBe(true);
    expect(isAllowedExternalUrl("http://localhost:3000")).toBe(true);
    expect(isAllowedExternalUrl("mailto:a@b.com")).toBe(true);
    expect(isAllowedExternalUrl("tel:+1234567")).toBe(true);
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedExternalUrl("data:text/html,<script>1</script>")).toBe(false);

    const openExternal = vi.fn().mockResolvedValue(undefined);
    const navigate = vi.fn();
    openExternalUrl("javascript:alert(1)", {
      projectId: "proj-1",
      featureEnv: { surface: "web", viewport: "wide", pointer: "fine" },
      navigate,
      openExternal,
    });
    expect(openExternal).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});

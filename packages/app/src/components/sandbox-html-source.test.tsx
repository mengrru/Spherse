import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PreviewSandboxHostApi } from "../lib/host-bridge";
import { useSandboxHtmlSource, type SandboxHtmlSourceRequest } from "./sandbox-html-source";

function makeSandbox(overrides: Partial<PreviewSandboxHostApi> = {}): PreviewSandboxHostApi {
  return {
    ensureReady: vi.fn().mockResolvedValue(true),
    getActiveSandboxOrigin: vi.fn().mockReturnValue("https://sandbox.example"),
    getFileFrameUrl: vi.fn(),
    registerCard: vi.fn(),
    readPreviewResource: vi.fn(),
    ...overrides,
  } as unknown as PreviewSandboxHostApi;
}

describe("useSandboxHtmlSource (inline mode)", () => {
  it("registers an inline card, disposes it on collapse, and resets state to loading", async () => {
    const dispose = vi.fn();
    const registerCard = vi.fn().mockReturnValue({
      url: "https://sandbox.example/__card/c1",
      dispose,
    });
    const sandbox = makeSandbox({ registerCard });

    const { result, rerender, unmount } = renderHook(
      (props: SandboxHtmlSourceRequest) => useSandboxHtmlSource(props),
      {
        initialProps: {
          kind: "inline",
          sandbox,
          projectId: "p1",
          html: "<div>hello</div>",
          baseDir: "",
          runtime: null,
          enabled: true,
        },
      },
    );

    await waitFor(() => {
      expect(result.current).toEqual({
        kind: "sandbox-url",
        url: "https://sandbox.example/__card/c1",
        origin: "https://sandbox.example",
      });
    });

    rerender({
      kind: "inline",
      sandbox,
      projectId: "p1",
      html: "<div>hello</div>",
      baseDir: "",
      runtime: null,
      enabled: false,
    });

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual({ kind: "loading" });

    rerender({
      kind: "inline",
      sandbox,
      projectId: "p1",
      html: null,
      baseDir: "",
      runtime: null,
      enabled: true,
    });
    expect(result.current).toEqual({ kind: "loading" });
    unmount();
  });

  it("falls back to opaque srcdoc when cross-origin sandbox is unavailable", async () => {
    const sandbox = makeSandbox({
      ensureReady: vi.fn().mockResolvedValue(false),
      getActiveSandboxOrigin: vi.fn().mockReturnValue(null),
    });

    const { result } = renderHook(() =>
      useSandboxHtmlSource({
        kind: "inline",
        sandbox,
        projectId: "p1",
        html: "<div>offline</div>",
        baseDir: "",
        runtime: null,
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.kind).toBe("opaque-srcdoc");
    });
    if (result.current.kind === "opaque-srcdoc") {
      expect(result.current.srcDoc).toContain("<div>offline</div>");
    }
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SdkHostInfo } from "../types.js";

const mockCall = vi.fn();

vi.mock("../runtime/messaging.js", () => ({
  call: mockCall,
}));

const BASE_HOST: SdkHostInfo = {
  surface: "desktop",
  viewport: "wide",
  locale: "zh-CN",
  colorScheme: "light",
  container: "home",
  project: { id: "p1", name: "Demo" },
  capabilities: {
    floatingChat: true,
    floatingContent: true,
    splitPane: true,
    fileUpload: true,
    fileDownload: true,
    agentTrigger: true,
    clipboardWrite: true,
  },
};

describe("host runtime", () => {
  beforeEach(() => {
    vi.resetModules();
    mockCall.mockReset();
  });

  it("deduplicates concurrent getHost calls and updates cached host", async () => {
    let resolveCall!: (info: SdkHostInfo) => void;
    mockCall.mockImplementation(
      () => new Promise<SdkHostInfo>((resolve) => {
        resolveCall = resolve;
      }),
    );

    const { getHost, peekHost } = await import("../runtime/host.js");
    expect(peekHost()).toBeNull();

    const p1 = getHost();
    const p2 = getHost();
    expect(mockCall).toHaveBeenCalledTimes(1);
    expect(mockCall).toHaveBeenCalledWith("host.get", {});

    resolveCall(BASE_HOST);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(BASE_HOST);
    expect(r2).toEqual(BASE_HOST);
    expect(peekHost()).toEqual(BASE_HOST);
  });

  it("does not clobber newer host:change updates when an older getHost resolves late", async () => {
    let resolveCall!: (info: SdkHostInfo) => void;
    mockCall.mockImplementation(
      () => new Promise<SdkHostInfo>((resolve) => {
        resolveCall = resolve;
      }),
    );

    const { getHost, applyHostUpdate, peekHost } = await import("../runtime/host.js");
    const pending = getHost();
    const newer: SdkHostInfo = { ...BASE_HOST, colorScheme: "dark" };
    applyHostUpdate(newer);

    resolveCall(BASE_HOST);
    const result = await pending;
    expect(result).toEqual(newer);
    expect(peekHost()).toEqual(newer);
  });

  it("clears in-flight promise on rejection and allows a clean retry", async () => {
    mockCall.mockRejectedValueOnce(new Error("spherse:timeout")).mockResolvedValueOnce(BASE_HOST);
    const { getHost, peekHost } = await import("../runtime/host.js");

    await expect(getHost()).rejects.toThrow("spherse:timeout");
    expect(peekHost()).toBeNull();

    await expect(getHost()).resolves.toEqual(BASE_HOST);
    expect(mockCall).toHaveBeenCalledTimes(2);
    expect(peekHost()).toEqual(BASE_HOST);
  });
});

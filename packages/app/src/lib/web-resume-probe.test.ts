import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupWebResumeProbe } from "./web-resume-probe";
import { useBusStore } from "../stores/bus-store";
import { useChatSessionStore } from "../features/chat/runtime/session-store";
import { createMockHostBridge } from "../test/host-bridge";
import { installFakeRpc } from "../test/rpc";

vi.mock("./rpc/shared", async (importOriginal) =>
  (await import("../test/rpc")).mockSharedRpcClient(importOriginal));

let resumeProbeSpy: ReturnType<typeof vi.fn>;
let resumeProbeAllSpy: ReturnType<typeof vi.fn>;
let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  resumeProbeSpy = vi.spyOn(useBusStore.getState(), "resumeProbe").mockReturnValue();
  resumeProbeAllSpy = vi.spyOn(useChatSessionStore.getState(), "resumeProbeAll").mockReturnValue();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function firePageshow(persisted: boolean) {
  window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted }));
}

describe("setupWebResumeProbe", () => {
  it("does not probe when the page was hidden shorter than the threshold", () => {
    dispose = setupWebResumeProbe();
    vi.setSystemTime(0);
    setVisibility("hidden");
    vi.setSystemTime(29_999);
    setVisibility("visible");
    expect(resumeProbeSpy).not.toHaveBeenCalled();
    expect(resumeProbeAllSpy).not.toHaveBeenCalled();
  });

  it("probes bus and all chat sessions when hidden >= threshold", () => {
    dispose = setupWebResumeProbe();
    vi.setSystemTime(0);
    setVisibility("hidden");
    vi.setSystemTime(30_000);
    setVisibility("visible");
    expect(resumeProbeSpy).toHaveBeenCalledTimes(1);
    expect(resumeProbeAllSpy).toHaveBeenCalledTimes(1);
  });

  it("probes on bfcache restore (pageshow persisted)", () => {
    dispose = setupWebResumeProbe();
    vi.setSystemTime(0);
    firePageshow(true);
    expect(resumeProbeSpy).toHaveBeenCalledTimes(1);
    expect(resumeProbeAllSpy).toHaveBeenCalledTimes(1);
  });

  it("ignores non-persisted pageshow", () => {
    dispose = setupWebResumeProbe();
    firePageshow(false);
    expect(resumeProbeSpy).not.toHaveBeenCalled();
  });

  it("debounces probes within 10s", () => {
    dispose = setupWebResumeProbe();
    vi.setSystemTime(0);
    setVisibility("hidden");
    vi.setSystemTime(30_000);
    setVisibility("visible");
    expect(resumeProbeSpy).toHaveBeenCalledTimes(1);

    vi.setSystemTime(30_500);
    firePageshow(true);
    expect(resumeProbeSpy).toHaveBeenCalledTimes(1);

    vi.setSystemTime(50_000);
    firePageshow(true);
    expect(resumeProbeSpy).toHaveBeenCalledTimes(2);
  });

  it("stops listening after dispose", () => {
    dispose = setupWebResumeProbe();
    dispose();
    dispose = null;
    vi.setSystemTime(0);
    setVisibility("hidden");
    vi.setSystemTime(60_000);
    setVisibility("visible");
    firePageshow(true);
    expect(resumeProbeSpy).not.toHaveBeenCalled();
    expect(resumeProbeAllSpy).not.toHaveBeenCalled();
  });

  it("probes the rpc transport of the bound bus on resume", async () => {
    resumeProbeSpy.mockRestore();
    const { transport } = installFakeRpc();
    await useBusStore.getState().init(createMockHostBridge() as never);
    expect(transport.probe).not.toHaveBeenCalled();
    dispose = setupWebResumeProbe();

    vi.setSystemTime(0);
    setVisibility("hidden");
    vi.setSystemTime(60_000);
    setVisibility("visible");

    expect(transport.probe).toHaveBeenCalledTimes(1);
    useBusStore.getState().teardown();
  });

  it("probes on browser online event and stops after dispose", () => {
    dispose = setupWebResumeProbe();
    vi.setSystemTime(1000);
    window.dispatchEvent(new Event("online"));
    expect(resumeProbeSpy).toHaveBeenCalledTimes(1);
    expect(resumeProbeAllSpy).toHaveBeenCalledTimes(1);

    dispose();
    dispose = null;
    vi.setSystemTime(20_000);
    window.dispatchEvent(new Event("online"));
    expect(resumeProbeSpy).toHaveBeenCalledTimes(1);
  });
});

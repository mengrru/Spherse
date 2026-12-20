import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bumpBusResumedAt, connectMockBus, emitBusEvent, stubMockBusSocket, teardownMockBus } from "../../test/bus";
import { renderWithProviders } from "../../test/render";
import { queryClient as globalQueryClient } from "../../queries/client";
import { projectQueryKeys } from "../../queries/keys";
import { FloatingPanelsQueryBridge } from "./FloatingPanelsQueryBridge";

vi.mock("../../lib/rpc/shared", async (importOriginal) =>
  (await import("../../test/rpc")).mockSharedRpcClient(importOriginal));

beforeEach(() => {
  stubMockBusSocket();
});

afterEach(() => {
  teardownMockBus();
  vi.restoreAllMocks();
});

describe("FloatingPanelsQueryBridge", () => {
  it("invalidates floating-panels query when project.yaml changes", async () => {
    renderWithProviders(<FloatingPanelsQueryBridge />);
    await connectMockBus();
    const invalidate = vi.spyOn(globalQueryClient, "invalidateQueries");

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { eventType: "change", path: ".spherse/project.yaml" },
    });

    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectQueryKeys.floatingPanels("p1") });
  });

  it("ignores other file paths and invalidates on reconnect", async () => {
    renderWithProviders(<FloatingPanelsQueryBridge />);
    await connectMockBus();
    const invalidate = vi.spyOn(globalQueryClient, "invalidateQueries");

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { eventType: "change", path: "widgets/clock.html" },
    });
    expect(invalidate).not.toHaveBeenCalled();

    bumpBusResumedAt();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectQueryKeys.floatingPanels("p1") });
  });
});

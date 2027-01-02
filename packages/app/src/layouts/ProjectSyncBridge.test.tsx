import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { SyncStatusSnapshotContract } from "@spherse/contracts";
import {
  connectMockBus,
  emitBusEvent,
  stubMockBusSocket,
  teardownMockBus,
} from "../test/bus";
import { createMockHostBridge } from "../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../test/render";
import { queryClient } from "../queries/client";
import { projectQueryKeys } from "../queries/keys";
import { clearProjectQueries } from "../queries/project/lifecycle";
import { ProjectProvider } from "../context/project-context";
import { ProjectSyncBridge } from "./ProjectSyncBridge";

vi.mock("../lib/rpc/shared", async (importOriginal) =>
  (await import("../test/rpc")).mockSharedRpcClient(importOriginal));

vi.mock("sonner", () => ({
  toast: {
    warning: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe("ProjectSyncBridge", () => {
  beforeEach(async () => {
    stubMockBusSocket();
    await connectMockBus();
  });

  afterEach(() => {
    cleanup();
    teardownMockBus();
    queryClient.clear();
    vi.clearAllMocks();
  });

  it("updates cloud sync query cache, deduplicates conflict/paused toasts, and batches fileTree invalidation on pulled paths", () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    renderWithProviders(
      <ProjectProvider projectId="p1" projectRoot="/tmp/p1">
        <ProjectSyncBridge />
      </ProjectProvider>,
      {
        bridge: createMockHostBridge({ surface: "browser" }),
        queryClient: createTestQueryClient(),
      },
    );

    const statusWithConflict: SyncStatusSnapshotContract = {
      phase: "idle",
      cloudSpaceId: "sp-1",
      cloudSpaceName: "Sync World",
      role: "owner",
      lastSyncedRevision: 3,
      lastSyncedAt: 1_700_000_000_000,
      pendingConflicts: [
        {
          canonicalPath: "notes/a.md",
          conflictPath: "notes/a.conflict-20270102-120000-ab12.md",
          detectedAt: 1_700_000_000_000,
        },
      ],
      skippedOversized: [],
      quota: null,
      lastError: null,
    };

    emitBusEvent({
      channel: "sync",
      projectId: "p1",
      type: "status",
      payload: statusWithConflict,
    });

    expect(queryClient.getQueryData(projectQueryKeys.cloudSync("p1"))).toEqual(statusWithConflict);
    expect(toast.warning).toHaveBeenCalledTimes(1);

    emitBusEvent({
      channel: "sync",
      projectId: "p1",
      type: "status",
      payload: statusWithConflict,
    });
    expect(toast.warning).toHaveBeenCalledTimes(1);

    emitBusEvent({
      channel: "sync",
      projectId: "p1",
      type: "status",
      payload: { ...statusWithConflict, phase: "paused_deleted" },
    });
    expect(toast.warning).toHaveBeenCalledTimes(2);

    invalidateSpy.mockClear();
    emitBusEvent({
      channel: "sync",
      projectId: "p1",
      type: "pulled",
      payload: {
        paths: [
          ".spherse/project.yaml",
          ".spherse/theme.css",
          ".spherse/skills/writer/SKILL.md",
          ".spherse/agents/bot/profile.md",
          "notes/a.md",
          "notes/b.md",
        ],
        headRevision: 4,
      },
    });

    const invalidatedKeys = invalidateSpy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
    expect(invalidatedKeys).toContain(JSON.stringify(projectQueryKeys.skills("p1")));
    expect(invalidatedKeys).toContain(JSON.stringify(projectQueryKeys.themeSettings("p1")));
    expect(invalidatedKeys).toContain(JSON.stringify(projectQueryKeys.agents("p1")));
    expect(invalidatedKeys).toContain(JSON.stringify(projectQueryKeys.welcomePage("p1")));
    const fileTreeKey = JSON.stringify(projectQueryKeys.fileTree("p1"));
    expect(invalidatedKeys.filter((k) => k === fileTreeKey)).toHaveLength(1);
  });

  it("does not re-toast pre-existing cached conflicts on mount and drops stale status events after clearProjectQueries", () => {
    const existingStatus: SyncStatusSnapshotContract = {
      phase: "idle",
      cloudSpaceId: "sp-2",
      cloudSpaceName: "Existing Conflict Space",
      role: "owner",
      lastSyncedRevision: 4,
      lastSyncedAt: 1_700_000_000_000,
      pendingConflicts: [
        {
          canonicalPath: "notes/x.md",
          conflictPath: "notes/x.conflict-20270102-120000-cd34.md",
          detectedAt: 1_700_000_000_000,
        },
      ],
      skippedOversized: [],
      quota: null,
      lastError: null,
    };
    queryClient.setQueryData(projectQueryKeys.cloudSync("p2"), existingStatus);

    renderWithProviders(
      <ProjectProvider projectId="p2" projectRoot="/tmp/p2">
        <ProjectSyncBridge />
      </ProjectProvider>,
      {
        bridge: createMockHostBridge({ surface: "browser" }),
        queryClient: createTestQueryClient(),
      },
    );

    emitBusEvent({
      channel: "sync",
      projectId: "p2",
      type: "status",
      payload: existingStatus,
    });
    expect(toast.warning).not.toHaveBeenCalled();

    clearProjectQueries("p2");
    expect(queryClient.getQueryData(projectQueryKeys.cloudSync("p2"))).toBeUndefined();

    emitBusEvent({
      channel: "sync",
      projectId: "p2",
      type: "status",
      payload: { ...existingStatus, lastSyncedRevision: 5 },
    });
    expect(queryClient.getQueryData(projectQueryKeys.cloudSync("p2"))).toBeUndefined();
  });
});

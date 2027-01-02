import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RpcErrorCode } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";
import { connectMockBus, emitBusEvent, stubMockBusSocket, teardownMockBus } from "../test/bus";
import { createMockProjectRpc } from "../test/rpc";
import { useWatchedHtmlFile, type UseWatchedHtmlFileOptions } from "./use-watched-html-file";

vi.mock("../lib/rpc/shared", async (importOriginal) =>
  (await import("../test/rpc")).mockSharedRpcClient(importOriginal));

describe("useWatchedHtmlFile", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubMockBusSocket();
  });

  afterEach(() => {
    teardownMockBus();
    vi.useRealTimers();
  });

  it("invokes onWatchChangeWhenMissing when a missing watchPath is created", async () => {
    const onWatchChangeWhenMissing = vi.fn();
    renderHook(() =>
      useWatchedHtmlFile({
        projectId: "p1",
        path: null,
        watchPath: "index.html",
        onWatchChangeWhenMissing,
      }),
    );
    await connectMockBus();

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { path: "index.html" },
    });
    act(() => vi.advanceTimersByTime(300));

    expect(onWatchChangeWhenMissing).toHaveBeenCalledTimes(1);
  });

  it("invokes onFileMissing when an active watched file is deleted", async () => {
    const rpc = createMockProjectRpc({
      "content.stat": () =>
        Promise.reject(new RpcCallError("content.stat", RpcErrorCode.AppNotFound, "missing")),
    });
    const onFileMissing = vi.fn();
    renderHook(() =>
      useWatchedHtmlFile({
        projectId: "p1",
        rpc,
        path: "welcome.html",
        onFileMissing,
      }),
    );
    await connectMockBus();

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { path: "welcome.html" },
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(onFileMissing).toHaveBeenCalledTimes(1);
    });
  });

  it("cancels a pending debounce timer when path changes within 300ms", async () => {
    const { result, rerender } = renderHook(
      (props: UseWatchedHtmlFileOptions) => useWatchedHtmlFile(props),
      { initialProps: { projectId: "p1", path: "a.html" } },
    );
    await connectMockBus();

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { path: "a.html" },
    });
    act(() => vi.advanceTimersByTime(150));

    rerender({ projectId: "p1", path: "b.html" });
    act(() => vi.advanceTimersByTime(300));

    expect(result.current.reloadKey).toBe(0);
  });

  it("verifies existence via statProjectFile and isolates state across projects", async () => {
    let isDirectory = true;
    const rpc = createMockProjectRpc({
      "content.stat": () => Promise.resolve({ size: 10, mtime: 1, isDirectory }),
    });

    const { result, rerender } = renderHook(
      (props: UseWatchedHtmlFileOptions) => useWatchedHtmlFile(props),
      {
        initialProps: {
          projectId: "p1",
          rpc,
          path: "panel.html",
          verifyWithStat: true,
        },
      },
    );

    await waitFor(() => {
      expect(result.current.loadError).toBe(true);
      expect(result.current.readyToRenderFrame).toBe(false);
    });

    isDirectory = false;
    act(() => {
      result.current.refresh();
    });

    await waitFor(() => {
      expect(result.current.loadError).toBe(false);
      expect(result.current.readyToRenderFrame).toBe(true);
    });

    rerender({
      projectId: "p2",
      rpc,
      path: "panel.html",
      verifyWithStat: true,
    });
    expect(result.current.readyToRenderFrame).toBe(false);
    await waitFor(() => {
      expect(result.current.readyToRenderFrame).toBe(true);
    });
  });

  it("reloads watched HTML when sync pulled updates the HTML file or sibling/sub-directory assets", async () => {
    const { result } = renderHook(() =>
      useWatchedHtmlFile({
        projectId: "p1",
        path: "apps/board/index.html",
      }),
    );
    await connectMockBus();

    emitBusEvent({
      channel: "sync",
      projectId: "p1",
      type: "pulled",
      payload: { paths: ["notes/unrelated.md"], headRevision: 2 },
    });
    act(() => vi.advanceTimersByTime(300));
    expect(result.current.reloadKey).toBe(0);

    emitBusEvent({
      channel: "sync",
      projectId: "p1",
      type: "pulled",
      payload: { paths: ["apps/board/index.data.json"], headRevision: 3 },
    });
    act(() => vi.advanceTimersByTime(300));
    expect(result.current.reloadKey).toBe(1);
  });
});

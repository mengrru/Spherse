import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createMockProjectRpc } from "../../../test/rpc";
import { useContentEditor } from "./useContentEditor";

let fsWatchHandler: ((type: string, payload: unknown) => void) | null = null;

vi.mock("../../../hooks/useBusSubscription", () => ({
  useBusSubscription: (
    _projectId: string,
    channel: string,
    handler: (type: string, payload: unknown) => void,
  ) => {
    if (channel === "fs-watch") fsWatchHandler = handler;
  },
}));

describe("useContentEditor reloadFromDisk", () => {
  it("clears conflict and updates content on successful reload", async () => {
    const setContent = vi.fn();
    const rpc = createMockProjectRpc({
      "content.read": () => ({ path: "notes/a.md", content: "fresh", binary: false }),
    });
    const { result } = renderHook(() =>
      useContentEditor({
        rpc,
        projectId: "p1",
        filePath: "notes/a.md",
        content: "initial",
        setContent,
      }),
    );

    act(() => {
      result.current.enterEdit();
    });
    act(() => {
      fsWatchHandler?.("change", { path: "notes/a.md" });
    });
    expect(result.current.conflict).toBe(true);

    await act(async () => {
      await result.current.reloadFromDisk();
    });

    expect(setContent).toHaveBeenCalledWith("fresh");
    expect(result.current.editedContent).toBe("fresh");
    expect(result.current.conflict).toBe(false);
    expect(result.current.saveError).toBeNull();
  });

  it("sets saveError and preserves conflict banner when reloadFromDisk fails", async () => {
    const setContent = vi.fn();
    const rpc = createMockProjectRpc({
      "content.read": () => Promise.reject(new Error("read failed")),
    });
    const { result } = renderHook(() =>
      useContentEditor({
        rpc,
        projectId: "p1",
        filePath: "notes/a.md",
        content: "initial",
        setContent,
      }),
    );

    act(() => {
      result.current.enterEdit();
    });
    act(() => {
      fsWatchHandler?.("change", { path: "notes/a.md" });
    });
    expect(result.current.conflict).toBe(true);

    await act(async () => {
      await result.current.reloadFromDisk();
    });

    expect(setContent).not.toHaveBeenCalled();
    expect(result.current.saveError).toBe("read failed");
    expect(result.current.conflict).toBe(true);
  });
});

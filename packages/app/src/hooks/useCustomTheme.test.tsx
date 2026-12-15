import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCustomTheme } from "./useCustomTheme";
import { bumpBusResumedAt, connectMockBus, emitBusEvent, stubMockBusSocket, teardownMockBus } from "../test/bus";

vi.mock("../lib/rpc/shared", async (importOriginal) =>
  (await import("../test/rpc")).mockSharedRpcClient(importOriginal));

beforeEach(() => {
  document.getElementById("custom-theme-link")?.remove();
  for (const el of document.querySelectorAll("link[data-custom-theme-stale]")) {
    el.remove();
  }
  stubMockBusSocket();
});

afterEach(() => {
  teardownMockBus();
});

function currentLink(): HTMLLinkElement | null {
  return document.getElementById("custom-theme-link") as HTMLLinkElement | null;
}

describe("useCustomTheme", () => {
  it("mounts a theme stylesheet link for the active project", () => {
    renderHook(() => useCustomTheme("/tmp/p1", "http://localhost:5173", "p1", null));
    const link = currentLink();
    expect(link).not.toBeNull();
    expect(link?.rel).toBe("stylesheet");
    expect(link?.href).toContain("/api/projects/p1/preview/.spherse/theme.css");
  });

  it("no-ops without project context", () => {
    renderHook(() => useCustomTheme(undefined, "http://localhost:5173", "p1", null));
    expect(currentLink()).toBeNull();
  });

  it("replaces the link when fs-watch reports theme.css changed", async () => {
    renderHook(() => useCustomTheme("/tmp/p1", "http://localhost:5173", "p1", null));
    await connectMockBus();
    const firstLink = currentLink();
    expect(firstLink).toBeTruthy();

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { eventType: "change", path: ".spherse/theme.css" },
    });

    const secondLink = currentLink();
    expect(secondLink).toBeTruthy();
    expect(secondLink).not.toBe(firstLink);
    expect(secondLink?.href).toContain("/api/projects/p1/preview/.spherse/theme.css");
  });

  it("ignores fs-watch events for other paths", async () => {
    renderHook(() => useCustomTheme("/tmp/p1", "http://localhost:5173", "p1", null));
    await connectMockBus();
    const firstLink = currentLink();

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { eventType: "change", path: "README.md" },
    });

    expect(currentLink()).toBe(firstLink);
  });

  it("remounts the link after a reconnect (resume compensation)", async () => {
    renderHook(() => useCustomTheme("/tmp/p1", "http://localhost:5173", "p1", null));
    await connectMockBus();
    const firstLink = currentLink();
    expect(firstLink).toBeTruthy();

    bumpBusResumedAt();

    const secondLink = currentLink();
    expect(secondLink).toBeTruthy();
    expect(secondLink).not.toBe(firstLink);
    expect(secondLink?.href).toContain("/api/projects/p1/preview/.spherse/theme.css");
  });

  it("keeps a loaded stylesheet attached until the replacement finishes loading", async () => {
    renderHook(() => useCustomTheme("/tmp/p1", "http://localhost:5173", "p1", null));
    await connectMockBus();
    const firstLink = currentLink()!;
    firstLink.dispatchEvent(new Event("load"));

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { eventType: "change", path: ".spherse/theme.css" },
    });

    const secondLink = currentLink()!;
    expect(secondLink).not.toBe(firstLink);
    expect(firstLink.isConnected).toBe(true);
    expect(firstLink).toHaveAttribute("data-custom-theme-stale", "true");

    secondLink.dispatchEvent(new Event("load"));
    expect(firstLink.isConnected).toBe(false);
    expect(secondLink.isConnected).toBe(true);
  });

  it("removes both new and stale links when theme.css fails to load (deleted)", async () => {
    renderHook(() => useCustomTheme("/tmp/p1", "http://localhost:5173", "p1", null));
    await connectMockBus();
    const firstLink = currentLink()!;
    firstLink.dispatchEvent(new Event("load"));

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { eventType: "change", path: ".spherse/theme.css" },
    });

    const secondLink = currentLink()!;
    secondLink.dispatchEvent(new Event("error"));
    expect(secondLink.isConnected).toBe(false);
    expect(firstLink.isConnected).toBe(false);
  });

  it("handles rapid refreshes without dropping the loaded stale stylesheet prematurely", async () => {
    renderHook(() => useCustomTheme("/tmp/p1", "http://localhost:5173", "p1", null));
    await connectMockBus();
    const firstLink = currentLink()!;
    firstLink.dispatchEvent(new Event("load"));

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { eventType: "change", path: ".spherse/theme.css" },
    });
    const secondLink = currentLink()!;

    emitBusEvent({
      channel: "fs-watch",
      projectId: "p1",
      type: "change",
      payload: { eventType: "change", path: ".spherse/theme.css" },
    });
    const thirdLink = currentLink()!;

    expect(secondLink.isConnected).toBe(false);
    expect(firstLink.isConnected).toBe(true);
    expect(thirdLink.isConnected).toBe(true);

    thirdLink.dispatchEvent(new Event("load"));
    expect(firstLink.isConnected).toBe(false);
  });

  it("removes previous project theme immediately when switching projects or unmounting", () => {
    const { rerender, unmount } = renderHook(
      ({ root, id }) => useCustomTheme(root, "http://localhost:5173", id, null),
      { initialProps: { root: "/tmp/p1", id: "p1" } },
    );
    const p1Link = currentLink()!;
    p1Link.dispatchEvent(new Event("load"));

    rerender({ root: "/tmp/p2", id: "p2" });
    const p2Link = currentLink()!;
    expect(p1Link.isConnected).toBe(false);
    expect(p2Link.href).toContain("/api/projects/p2/preview/.spherse/theme.css");

    unmount();
    expect(currentLink()).toBeNull();
  });
});

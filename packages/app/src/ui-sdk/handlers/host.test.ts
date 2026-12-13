import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../stores/app-store";
import { useSettingsStore } from "../../stores/settings-store";
import { createMockHostBridge } from "../../test/host-bridge";
import { stubMatchMedia } from "../../test/match-media";

const { dispatchAction } = await import("../registry");
await import("./host");

describe("host.get action", () => {
  beforeEach(() => {
    stubMatchMedia({ narrow: false });
    useSettingsStore.setState({ locale: "en", theme: "dark" });
    useAppStore.setState({
      projects: new Map([
        ["p1", { id: "p1", path: "/tmp/p1", name: "My Workspace", lastOpened: "2026-01-01" }],
      ]),
    });
  });

  it("returns the current host snapshot with container and capabilities", () => {
    const postMessage = vi.fn();
    const bridge = createMockHostBridge({ surface: "browser", saveBlob: vi.fn(async () => {}) });

    dispatchAction("host.get", {}, {
      client: null,
      projectId: "p1",
      navigate: vi.fn(),
      featureEnv: {
        surface: "browser",
        viewport: "wide",
        pointer: "fine",
        runtimeCapabilities: new Set(["triggers.listProject"]),
      },
      openExternal: vi.fn(),
      hostBridge: bridge,
      container: "side-panel",
      requestId: "req-host",
      source: { postMessage } as unknown as MessageEventSource,
    });

    expect(postMessage).toHaveBeenCalledWith(
      {
        type: "spherse:response",
        requestId: "req-host",
        ok: true,
        data: expect.objectContaining({
          surface: "browser",
          viewport: "wide",
          locale: "en",
          colorScheme: "dark",
          container: "side-panel",
          project: { id: "p1", name: "My Workspace" },
          capabilities: expect.objectContaining({
            floatingChat: true,
            floatingContent: true,
            splitPane: true,
            fileUpload: true,
            fileDownload: true,
            agentTrigger: true,
          }),
        }),
      },
      "*",
    );
  });
});

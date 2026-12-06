import { describe, expect, it, vi } from "vitest";
import type { Surface } from "../../lib/host-bridge";
import { createMockHostBridge } from "../../test/host-bridge";
import { createTestQueryClient, renderWithProviders } from "../../test/render";
import { UserFilePanel } from "./index";

const capturedProps: Array<{ uploadsEnabled?: boolean }> = [];

vi.mock("../../components/file-tree", () => ({
  FileTree: (props: { uploadsEnabled?: boolean }) => {
    capturedProps.push(props);
    return null;
  },
}));

vi.mock("./AiReadDenylistDialog", () => ({
  AiReadDenylistDialog: () => null,
}));

vi.mock("../../lib/use-connection", () => ({
  useApiClient: () => ({}),
  useConnection: () => ({ baseUrl: "http://localhost", accessToken: null }),
}));

function renderPanel(surface: Surface) {
  capturedProps.length = 0;
  return renderWithProviders(<UserFilePanel />, {
    bridge: createMockHostBridge({ surface }),
    queryClient: createTestQueryClient(),
    route: "/project/p1",
  });
}

describe("UserFilePanel surface gating", () => {
  it("disables file uploads on browser surface and enables them on desktop and web", () => {
    renderPanel("browser");
    expect(capturedProps.at(-1)?.uploadsEnabled).toBe(false);

    renderPanel("desktop");
    expect(capturedProps.at(-1)?.uploadsEnabled).toBe(true);

    renderPanel("web");
    expect(capturedProps.at(-1)?.uploadsEnabled).toBe(true);
  });
});

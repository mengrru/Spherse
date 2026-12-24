import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { createMockProjectRpc, createMockResourceClient } from "../../test/rpc";
import { getRegisteredSdkIframe } from "../../ui-sdk/iframe-registry";
import { ChatAgentProvider } from "./chat-agent-context";
import { HtmlCardRenderer } from "./HtmlCard";

const mockRpc = createMockProjectRpc({
  "content.save": vi.fn(async () => ({ ok: true as const })),
});
const mockResources = createMockResourceClient({
  getPreviewUrl: (path: string) => `http://localhost:5173/api/projects/p1/preview/${path}`,
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockRpc,
  useResourceClient: () => mockResources,
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

describe("HtmlCardRenderer", () => {
  it("mounts only one iframe at a time when expanded to fullscreen", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <HtmlCardRenderer card={{ type: "html", title: "Preview", html: "<p>hello</p>" }} />,
      { bridge: createMockHostBridge() },
    );

    expect(document.querySelectorAll("iframe")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "全屏查看" }));
    expect(document.querySelectorAll("iframe")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "关闭" }));
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
  });

  it("registers ChatAgentProvider runtime on both inline and fullscreen iframes", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <ChatAgentProvider agent={{ sessionId: "sess-42", agentId: "agent-7" }}>
        <HtmlCardRenderer card={{ type: "html", title: "Preview", html: "<p>hello</p>" }} />
      </ChatAgentProvider>,
      { bridge: createMockHostBridge(), projectId: "p1" },
    );

    const inlineIframe = document.querySelector("iframe") as HTMLIFrameElement;
    expect(getRegisteredSdkIframe(inlineIframe.contentWindow)).toMatchObject({
      projectId: "p1",
      container: "chat-card",
      runtime: { sessionId: "sess-42", agentId: "agent-7", projectId: "p1" },
    });

    await user.click(screen.getByRole("button", { name: "全屏查看" }));
    const fullscreenIframe = document.querySelector("iframe") as HTMLIFrameElement;
    expect(getRegisteredSdkIframe(fullscreenIframe.contentWindow)).toMatchObject({
      projectId: "p1",
      container: "chat-card",
      runtime: { sessionId: "sess-42", agentId: "agent-7", projectId: "p1" },
    });
  });
});

import { fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreviewSandboxHostApi } from "../../lib/host-bridge";
import { usePreviewTicketStore } from "../../stores/preview-ticket-store";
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

beforeEach(() => {
  usePreviewTicketStore.getState().clearAll();
  usePreviewTicketStore.getState().setTicket("p1", {
    baseUrl: "http://localhost:5173",
    ticket: "t1",
    expiresAt: Date.now() + 60_000,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HtmlCardRenderer", () => {
  it("mounts only one iframe at a time and hides iframe until onLoad across fullscreen toggles", () => {
    renderWithProviders(
      <HtmlCardRenderer card={{ type: "html", title: "Preview", html: "<p>hello</p>" }} />,
      { bridge: createMockHostBridge() },
    );

    const inlineIframe = document.querySelector("iframe") as HTMLIFrameElement;
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    expect(inlineIframe.className).toContain("opacity-0");

    fireEvent.load(inlineIframe);
    expect(inlineIframe.className).toContain("opacity-100");
    expect(inlineIframe.className).toContain("transition-opacity");

    fireEvent.click(screen.getByRole("button", { name: "全屏查看" }));
    const expandedIframe = document.querySelector("iframe") as HTMLIFrameElement;
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    expect(expandedIframe.className).toContain("opacity-0");

    fireEvent.load(expandedIframe);
    expect(expandedIframe.className).toContain("opacity-100");

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    const restoredIframe = document.querySelector("iframe") as HTMLIFrameElement;
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
    expect(restoredIframe.className).toContain("opacity-0");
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

  it("reveals file_path iframe onLoad and posts spherse:runtime to contentWindow", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<!doctype html><html><body><p>file card</p></body></html>", { status: 200 }),
    );
    renderWithProviders(
      <ChatAgentProvider agent={{ sessionId: "s1", agentId: "a1" }}>
        <HtmlCardRenderer card={{ type: "html", title: "File Card", file_path: "cards/demo.html" }} />
      </ChatAgentProvider>,
      { bridge: createMockHostBridge() },
    );

    const iframe = await waitFor(() => {
      const el = document.querySelector("iframe") as HTMLIFrameElement | null;
      expect(el).not.toBeNull();
      return el!;
    }, { interval: 1 });
    expect(iframe.className).toMatch(/opacity-0|transition-opacity/);

    const postMessage = vi.fn();
    Object.defineProperty(iframe, "contentWindow", {
      value: { postMessage },
      configurable: true,
    });
    fireEvent.load(iframe);

    expect(iframe.className).toContain("opacity-100");
    expect(postMessage).toHaveBeenCalledWith(
      { type: "spherse:runtime", sessionId: "s1", agentId: "a1", projectId: "p1" },
      "*",
    );
  });

  it("falls back to preview src when file_path fetch fails and still applies fade reveal", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("network"));
    renderWithProviders(
      <HtmlCardRenderer card={{ type: "html", title: "Fallback Card", file_path: "cards/fallback.html" }} />,
      { bridge: createMockHostBridge() },
    );

    const iframe = await waitFor(() => {
      const el = document.querySelector("iframe") as HTMLIFrameElement | null;
      expect(el).not.toBeNull();
      return el!;
    });
    expect(iframe).toHaveAttribute("src", "http://localhost:5173/api/projects/p1/preview/cards/fallback.html");
    expect(iframe.className).toContain("opacity-0");
    fireEvent.load(iframe);
    expect(iframe.className).toContain("opacity-100");
  });

  it("applies fade reveal across browser sandbox-url and opaque-srcdoc fallback paths", async () => {
    const sandboxReady: PreviewSandboxHostApi = {
      sandboxOrigin: "https://sandbox.spherse.test",
      getActiveSandboxOrigin: () => "https://sandbox.spherse.test",
      ensureReady: vi.fn(async () => true),
      getFileFrameUrl: () => null,
      registerCard: vi.fn(() => ({
        url: "https://sandbox.spherse.test/__host/h1/api/projects/p1/preview/__card/c1",
        dispose: vi.fn(),
      })),
      readPreviewResource: vi.fn(),
    };

    const view = renderWithProviders(
      <HtmlCardRenderer card={{ type: "html", title: "Sandbox Card", html: "<p>sb</p>" }} />,
      { bridge: createMockHostBridge({ surface: "browser", previewSandbox: sandboxReady }) },
    );

    const sandboxIframe = await waitFor(() => {
      const el = document.querySelector("iframe") as HTMLIFrameElement | null;
      expect(el).not.toBeNull();
      return el!;
    });
    expect(sandboxIframe).toHaveAttribute(
      "src",
      "https://sandbox.spherse.test/__host/h1/api/projects/p1/preview/__card/c1",
    );
    expect(sandboxIframe.className).toContain("opacity-0");
    fireEvent.load(sandboxIframe);
    expect(sandboxIframe.className).toContain("opacity-100");
    view.unmount();

    const sandboxDegraded: PreviewSandboxHostApi = {
      sandboxOrigin: null,
      getActiveSandboxOrigin: () => null,
      ensureReady: vi.fn(async () => false),
      getFileFrameUrl: () => null,
      registerCard: () => null,
      readPreviewResource: vi.fn(),
    };

    renderWithProviders(
      <HtmlCardRenderer card={{ type: "html", title: "Opaque Card", html: "<p>opaque</p>" }} />,
      { bridge: createMockHostBridge({ surface: "browser", previewSandbox: sandboxDegraded }) },
    );

    const opaqueIframe = await waitFor(() => {
      const el = document.querySelector("iframe") as HTMLIFrameElement | null;
      expect(el).not.toBeNull();
      return el!;
    }, { interval: 1 });
    expect(opaqueIframe.getAttribute("srcdoc")).toContain("data-spherse-fetch-proxy");
    expect(opaqueIframe.className).toMatch(/opacity-0|transition-opacity/);
    fireEvent.load(opaqueIframe);
    expect(opaqueIframe.className).toContain("opacity-100");
  });
});

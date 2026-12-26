import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostBridgeProvider } from "../context/host-bridge-context";
import type { HostBridge, PreviewSandboxHostApi } from "../lib/host-bridge";
import { useAppStore } from "../stores/app-store";
import { usePreviewTicketStore } from "../stores/preview-ticket-store";
import { getRegisteredSdkIframe } from "../ui-sdk/iframe-registry";
import { createMockResourceClient } from "../test/rpc";
import { SandboxedHtmlFrame } from "./SandboxedHtmlFrame";

vi.mock("../lib/use-connection", () => ({
  useResourceClient: () =>
    createMockResourceClient({
      baseUrl: "http://127.0.0.1:53972",
      getPreviewUrl: (relPath: string, version?: string | number) =>
        `http://127.0.0.1:53972/api/projects/p1/preview/__ticket/t1/${relPath}${version !== undefined ? `?v=${encodeURIComponent(String(version))}` : ""}`,
    }),
}));

function makeHostBridge(previewSandbox?: PreviewSandboxHostApi): HostBridge {
  return {
    surface: previewSandbox ? "browser" : "desktop",
    previewSandbox,
  } as unknown as HostBridge;
}

describe("SandboxedHtmlFrame", () => {
  beforeEach(() => {
    useAppStore.setState((s) => ({
      connection: {
        ...s.connection,
        baseUrl: "http://127.0.0.1:53972",
        accessToken: "tok",
      },
    }));
    usePreviewTicketStore.getState().clearAll();
    usePreviewTicketStore.getState().setTicket("p1", {
      baseUrl: "http://127.0.0.1:53972",
      ticket: "t1",
      expiresAt: Date.now() + 60_000,
    });
  });

  it("renders opaque sandbox iframe without allow-same-origin on desktop/web", () => {
    render(
      <HostBridgeProvider bridge={makeHostBridge()}>
        <SandboxedHtmlFrame projectId="p1" filePath="pages/welcome.html" title="Welcome" />
      </HostBridgeProvider>,
    );

    const iframe = screen.getByTitle("Welcome");
    expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-forms");
    expect(iframe).toHaveAttribute(
      "src",
      "http://127.0.0.1:53972/api/projects/p1/preview/__ticket/t1/pages/welcome.html",
    );
    expect(iframe.className).toContain("opacity-0");
    fireEvent.load(iframe);
    expect(iframe.className).toContain("opacity-100");
    expect(iframe.className).toContain("transition-opacity");
  });

  it("resets fade state when switching filePath and forwards onLoad", () => {
    const onLoad = vi.fn();
    const view = render(
      <HostBridgeProvider bridge={makeHostBridge()}>
        <SandboxedHtmlFrame
          projectId="p1"
          filePath="pages/a.html"
          title="Preview"
          onLoad={onLoad}
        />
      </HostBridgeProvider>,
    );

    const iframe = screen.getByTitle("Preview");
    fireEvent.load(iframe);
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(iframe.className).toContain("opacity-100");

    view.rerender(
      <HostBridgeProvider bridge={makeHostBridge()}>
        <SandboxedHtmlFrame
          projectId="p1"
          filePath="pages/b.html"
          title="Preview"
          onLoad={onLoad}
        />
      </HostBridgeProvider>,
    );
    expect(screen.getByTitle("Preview").className).toContain("opacity-0");
  });

  it("uses cross-origin sandbox URL on browser when sandbox is ready and does not remount on unstable onError prop", async () => {
    const ensureReady = vi.fn().mockResolvedValue(true);
    const getFileFrameUrl = vi.fn(
      (projectId: string, relPath: string) =>
        `https://sandbox.b.spherse.org/__host/h1/api/projects/${projectId}/preview/${relPath}`,
    );
    const sandbox: PreviewSandboxHostApi = {
      sandboxOrigin: "https://sandbox.b.spherse.org",
      getActiveSandboxOrigin: () => "https://sandbox.b.spherse.org",
      ensureReady,
      getFileFrameUrl,
      registerCard: () => null,
      readPreviewResource: vi.fn(),
    };
    const bridge = makeHostBridge(sandbox);

    const view = render(
      <HostBridgeProvider bridge={bridge}>
        <SandboxedHtmlFrame
          projectId="p1"
          filePath="pages/welcome.html"
          title="Welcome"
          onError={() => {}}
        />
      </HostBridgeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTitle("Welcome")).toBeInTheDocument();
    });
    const firstIframe = screen.getByTitle("Welcome") as HTMLIFrameElement;
    expect(firstIframe).toHaveAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
    expect(getRegisteredSdkIframe(firstIframe.contentWindow)).toMatchObject({
      projectId: "p1",
      baseDir: "pages/",
      container: "content-preview",
      sandboxOrigin: "https://sandbox.b.spherse.org",
    });
    expect(ensureReady).toHaveBeenCalledTimes(1);

    view.rerender(
      <HostBridgeProvider bridge={bridge}>
        <SandboxedHtmlFrame
          projectId="p1"
          filePath="pages/welcome.html"
          title="Welcome"
          onError={() => {}}
        />
      </HostBridgeProvider>,
    );

    expect(screen.getByTitle("Welcome")).toBe(firstIframe);
    expect(ensureReady).toHaveBeenCalledTimes(1);
  });

  it("falls back to opaque srcDoc when browser sandbox is degraded", async () => {
    const htmlBytes = new TextEncoder().encode("<html><head></head><body>hello</body></html>");
    const body = new Uint8Array(htmlBytes.byteLength);
    body.set(htmlBytes);

    const sandbox: PreviewSandboxHostApi = {
      sandboxOrigin: null,
      getActiveSandboxOrigin: () => null,
      ensureReady: vi.fn().mockResolvedValue(false),
      getFileFrameUrl: () => null,
      registerCard: () => null,
      readPreviewResource: vi.fn().mockResolvedValue({
        status: 200,
        contentType: "text/html",
        body: body.buffer,
      }),
    };

    render(
      <HostBridgeProvider bridge={makeHostBridge(sandbox)}>
        <SandboxedHtmlFrame
          projectId="p1"
          filePath="pages/welcome.html"
          container="home"
          title="Welcome"
        />
      </HostBridgeProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTitle("Welcome")).toBeInTheDocument();
    });
    const iframe = screen.getByTitle("Welcome") as HTMLIFrameElement;
    expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-forms");
    expect(iframe.getAttribute("srcdoc")).toContain("data-spherse-fetch-proxy");
    expect(getRegisteredSdkIframe(iframe.contentWindow)).toMatchObject({
      projectId: "p1",
      baseDir: "pages/",
      container: "home",
      sandboxOrigin: null,
    });
  });

  it("omits version query on initial load and appends ?v=reloadKey on reload in direct mode", () => {
    const { rerender } = render(
      <HostBridgeProvider bridge={makeHostBridge()}>
        <SandboxedHtmlFrame
          projectId="p1"
          filePath="pages/welcome.html"
          container="home"
          reloadKey={0}
          title="Welcome"
        />
      </HostBridgeProvider>,
    );

    const initial = screen.getByTitle("Welcome") as HTMLIFrameElement;
    expect(initial.getAttribute("src")).toContain("/preview/__ticket/t1/pages/welcome.html");
    expect(initial.getAttribute("src")).not.toContain("?v=");

    rerender(
      <HostBridgeProvider bridge={makeHostBridge()}>
        <SandboxedHtmlFrame
          projectId="p1"
          filePath="pages/welcome.html"
          container="home"
          reloadKey={2}
          title="Welcome"
        />
      </HostBridgeProvider>,
    );

    const reloaded = screen.getByTitle("Welcome") as HTMLIFrameElement;
    expect(reloaded.getAttribute("src")).toContain("/preview/__ticket/t1/pages/welcome.html?v=2");
  });
});

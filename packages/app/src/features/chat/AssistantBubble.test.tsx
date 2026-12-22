import { act, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSummary } from "../../lib/types";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { createMockProjectRpc, createMockResourceClient } from "../../test/rpc";
import { STREAM_FADE_CLASS } from "../../components/markdown-content/rehype-stream-fade";
import { AssistantBubble } from "./AssistantBubble";

const mockRpc = createMockProjectRpc();
const mockResources = createMockResourceClient({
  getPreviewUrl: (path: string) => `http://localhost:5173/api/projects/p1/preview/${path}`,
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockRpc,
  useResourceClient: () => mockResources,
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

const agent = { id: "a1", name: "Helper", alias: "" } as unknown as AgentSummary;

function renderBubble(props: Partial<Parameters<typeof AssistantBubble>[0]> = {}) {
  return renderWithProviders(
    <AssistantBubble agent={agent} text="hello" {...props} />,
    { bridge: createMockHostBridge() },
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("AssistantBubble", () => {
  it("opens external links through the shared link resolver instead of navigating", async () => {
    const user = userEvent.setup();
    const openExternal = vi.fn(async () => {});
    renderWithProviders(
      <AssistantBubble agent={agent} text="[docs](https://example.com/x)" />,
      { bridge: createMockHostBridge({ openExternal }) },
    );

    await user.click(screen.getByRole("link", { name: "docs" }));
    expect(openExternal).toHaveBeenCalledWith("https://example.com/x");
  });

  it("keeps in-page anchors inside the chat instead of forwarding to the browser", async () => {
    const user = userEvent.setup();
    const openExternal = vi.fn(async () => {});
    renderWithProviders(
      <AssistantBubble agent={agent} text="[jump](#section)" />,
      { bridge: createMockHostBridge({ openExternal }) },
    );

    await user.click(screen.getByRole("link", { name: "jump" }));
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("hides the footer while streaming, reserves footer height, and renders fade-in segments without a blinking cursor", () => {
    const { container } = renderBubble({ text: "流式渐出文本", streaming: true });
    expect(screen.queryByTitle("复制")).not.toBeInTheDocument();
    expect(container.querySelector('[aria-hidden="true"].h-6')).not.toBeNull();
    expect(container.textContent).not.toContain("|");
    const fadeSpans = container.querySelectorAll("p span");
    expect(fadeSpans.length).toBeGreaterThan(0);
    expect(fadeSpans[0].className).toContain(STREAM_FADE_CLASS);
  });

  it("keeps streaming fade spans alive during the settle window then switches cleanly to plain markdown", () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const view = renderBubble({ text: "hello world", streaming: true });
    expect(view.container.querySelectorAll("p span").length).toBeGreaterThan(0);

    view.rerender(<AssistantBubble agent={agent} text="hello world" streaming={false} />);
    expect(view.container.querySelectorAll("p span").length).toBeGreaterThan(0);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(view.container.querySelectorAll("p span")).toHaveLength(0);
    expect(view.container.textContent).toContain("hello world");
  });

  it("cancels settling cleanly if streaming resumes on retry within the settle window", () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const view = renderBubble({ text: "first attempt", streaming: true });
    view.rerender(<AssistantBubble agent={agent} text="first attempt" streaming={false} />);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    view.rerender(<AssistantBubble agent={agent} text="first attempt continued" streaming={true} />);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(view.container.querySelectorAll("p span").length).toBeGreaterThan(0);
  });

  it("renders single-tilde text literally in both streaming and loaded messages", () => {
    const streaming = renderBubble({ text: "内容A~内容B，内容C~内容D", streaming: true });
    expect(streaming.container.querySelector("del")).toBeNull();
    expect(streaming.container.textContent).toContain("内容A~内容B，内容C~内容D");
    streaming.unmount();

    const loaded = renderBubble({ text: "内容A~内容B，内容C~内容D" });
    expect(loaded.container.querySelector("del")).toBeNull();
    expect(loaded.container.textContent).toContain("内容A~内容B，内容C~内容D");
  });

  it("still renders double-tilde strikethrough in assistant messages", () => {
    const { container } = renderBubble({ text: "~~删除线~~" });
    expect(container.querySelector("del")?.textContent).toBe("删除线");
  });

  it("offers a retry action for errors and hides it when retry is suppressed", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { unmount } = renderBubble({
      text: "",
      error: { message: "boom" },
      onRetry,
    });
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    unmount();

    renderBubble({
      text: "",
      error: { message: "boom", retrySuppressed: true },
      onRetry,
    });
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });
});

import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createMockHostBridge } from "../../test/host-bridge";
import { renderWithProviders } from "../../test/render";
import { createMockResourceClient } from "../../test/rpc";
import { ProjectProvider } from "../../context/project-context";
import { UserBubble } from "./UserBubble";

const mockResources = createMockResourceClient({
  getPreviewUrl: (path: string) => `http://localhost:5173/api/projects/p1/preview/${path}`,
});

vi.mock("../../lib/use-connection", () => ({
  useResourceClient: () => mockResources,
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

describe("UserBubble", () => {
  it("renders a withdraw action when onWithdraw is provided", async () => {
    const user = userEvent.setup();
    const onWithdraw = vi.fn();
    renderWithProviders(
      <UserBubble text="hello" onWithdraw={onWithdraw} />,
      { bridge: createMockHostBridge() },
    );

    await user.click(screen.getByRole("button", { name: "撤回" }));
    await user.click(screen.getByRole("button", { name: "确认撤回" }));
    expect(onWithdraw).toHaveBeenCalledTimes(1);
  });

  it("omits the withdraw action without a handler", () => {
    renderWithProviders(<UserBubble text="hello" />, { bridge: createMockHostBridge() });
    expect(screen.queryByRole("button", { name: "撤回" })).not.toBeInTheDocument();
  });

  it("renders image attachments through the preview url and zooms via a body portal", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <UserBubble
        text="look at this"
        attachments={[{ type: "image", path: "uploads/pic.png", mimeType: "image/png" }]}
      />,
      { bridge: createMockHostBridge() },
    );

    const thumbnail = document.querySelector<HTMLImageElement>('img[src$="uploads/pic.png"]');
    expect(thumbnail).not.toBeNull();
    expect(thumbnail!.src).toBe("http://localhost:5173/api/projects/p1/preview/uploads/pic.png");

    await user.click(thumbnail!.closest("button")!);
    const dialog = screen.getByRole("dialog");
    expect(dialog.parentElement).toBe(document.body);
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();

    const fullImg = dialog.querySelector("img")!;
    await user.click(fullImg);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders the send failed bar with a retry action", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    renderWithProviders(
      <UserBubble text="hello" sendFailed onRetry={onRetry} />,
      { bridge: createMockHostBridge() },
    );

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("renders the timestamp only when showTime is set", () => {
    const { unmount } = renderWithProviders(
      <UserBubble text="hello" timestamp={Date.now()} />,
      { bridge: createMockHostBridge() },
    );
    expect(document.querySelector("time")).toBeNull();
    unmount();

    renderWithProviders(
      <UserBubble text="hello" timestamp={Date.now()} showTime />,
      { bridge: createMockHostBridge() },
    );
    expect(document.querySelector("time")).not.toBeNull();
  });

  it("renders file attachment chips with filename and size, hides CopyButton on attachment-only messages, and gates download by runtime capability", async () => {
    const user = userEvent.setup();
    const downloadFile = vi.fn(async () => undefined);
    const desktopBridge = createMockHostBridge({
      surface: "desktop",
      desktopProject: {
        selectDirectory: vi.fn(async () => null),
        selectSkillZip: vi.fn(async () => null),
        openProject: vi.fn(async () => null),
        addOpenProject: vi.fn(async () => {}),
        closeProject: vi.fn(async () => {}),
        openProjectFolder: vi.fn(async () => {}),
        openFileExternal: vi.fn(async () => {}),
        downloadFile,
      },
    });
    const fileAtt = {
      type: "file" as const,
      path: ".spherse/attachments/1-abcdef12.pdf",
      mimeType: "application/pdf",
      name: "Q4 Report.pdf",
      size: 2048,
    };

    const { unmount } = renderWithProviders(
      <ProjectProvider projectId="p1" projectRoot="/tmp/demo">
        <UserBubble text="" attachments={[fileAtt]} />
      </ProjectProvider>,
      { bridge: desktopBridge },
    );

    expect(screen.getByText("Q4 Report.pdf")).toBeInTheDocument();
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "复制" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下载文件" }));
    expect(downloadFile).toHaveBeenCalledWith("/tmp/demo/.spherse/attachments/1-abcdef12.pdf", "Q4 Report.pdf");
    unmount();

    const browserBridge = createMockHostBridge({ surface: "browser" });
    renderWithProviders(<UserBubble text="" attachments={[fileAtt]} />, { bridge: browserBridge });
    expect(screen.getByText("Q4 Report.pdf")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "下载文件" })).not.toBeInTheDocument();
  });
});

import { QueryClientProvider } from "@tanstack/react-query";
import { I18nProvider } from "@spherse/i18n/react";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { CONTENT_ERROR_CODES, RpcErrorCode } from "@spherse/contracts";
import { RpcCallError } from "@spherse/rpc";
import { createTestQueryClient } from "../../../test/render";
import { createMockProjectRpc, type MockProjectRpcHandlers } from "../../../test/rpc";
import { useContentFile } from "./useContentFile";

function setup(
  handlers: MockProjectRpcHandlers,
  filePath = "a.md",
) {
  const rpc = createMockProjectRpc(handlers);
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nProvider locale="en">
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </I18nProvider>
  );
  return renderHook(() => useContentFile("p1", rpc, filePath), { wrapper });
}

describe("useContentFile", () => {
  it("returns file content", async () => {
    const { result } = setup({ "content.read": vi.fn().mockResolvedValue({ path: "a.md", content: "hi", binary: false }) });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.content).toBe("hi");
    expect(result.current.notFound).toBe(false);
  });

  it("probes video and image files with content.stat instead of reading file bytes", async () => {
    const readSpy = vi.fn();
    const statSpy = vi.fn().mockResolvedValue({ size: 1024 * 1024, mtime: 123, isDirectory: false });

    const video = setup({ "content.read": readSpy, "content.stat": statSpy }, "clips/demo.webm");
    await waitFor(() => expect(video.result.current.loading).toBe(false));
    expect(statSpy).toHaveBeenCalledWith({ path: "clips/demo.webm" });
    expect(readSpy).not.toHaveBeenCalled();
    expect(video.result.current.binary).toBe(true);
    expect(video.result.current.error).toBeNull();

    const image = setup({ "content.read": readSpy, "content.stat": statSpy }, "images/cover.png");
    await waitFor(() => expect(image.result.current.loading).toBe(false));
    expect(statSpy).toHaveBeenCalledWith({ path: "images/cover.png" });
    expect(readSpy).not.toHaveBeenCalled();
    expect(image.result.current.binary).toBe(true);
  });

  it("reports an error without retrying when a media path resolves to a directory", async () => {
    const statSpy = vi.fn().mockResolvedValue({ size: 0, mtime: 1, isDirectory: true });
    const { result } = setup({ "content.stat": statSpy }, "folder.webm");
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe("Failed to load file");
    expect(result.current.notFound).toBe(false);
    expect(statSpy).toHaveBeenCalledTimes(1);
  });

  it("flags notFound only for the file-not-found error code", async () => {
    const { result } = setup({
      "content.read": vi.fn().mockRejectedValue(
        new RpcCallError("Not found", RpcErrorCode.AppNotFound, { code: CONTENT_ERROR_CODES.FILE_NOT_FOUND }),
      ),
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.notFound).toBe(true);
    expect(result.current.error).toBe("File not found");

    const missingVideo = setup(
      {
        "content.stat": vi.fn().mockRejectedValue(
          new RpcCallError("Not found", RpcErrorCode.AppNotFound, { code: CONTENT_ERROR_CODES.FILE_NOT_FOUND }),
        ),
      },
      "missing.webm",
    );
    await waitFor(() => expect(missingVideo.result.current.loading).toBe(false));
    expect(missingVideo.result.current.notFound).toBe(true);
    expect(missingVideo.result.current.error).toBe("File not found");
  });

  it("maps access denied to a localized message without retrying", async () => {
    const readSpy = vi.fn().mockRejectedValue(new RpcCallError("Access denied", RpcErrorCode.AppAccessDenied));
    const { result } = setup({ "content.read": readSpy });
    await waitFor(() => expect(result.current.loading).toBe(false), { timeout: 3000 });
    expect(result.current.error).toBe("You don't have access to this file");
    expect(readSpy).toHaveBeenCalledTimes(1);
  });

  it("does not flag notFound for project-level 404s", async () => {
    const { result } = setup({
      "content.read": vi.fn().mockRejectedValue(new RpcCallError("Unknown project", RpcErrorCode.AppNotFound)),
    });
    await waitFor(() => expect(result.current.loading).toBe(false), { timeout: 3000 });
    expect(result.current.notFound).toBe(false);
    expect(result.current.error).toBe("Space is temporarily unavailable. Please refresh later");
  });

  it("does not flag notFound for server or network errors", async () => {
    const server = setup({
      "content.read": vi.fn().mockRejectedValue(new RpcCallError("boom", RpcErrorCode.InternalError)),
    });
    await waitFor(() => expect(server.result.current.loading).toBe(false), { timeout: 3000 });
    expect(server.result.current.notFound).toBe(false);
    expect(server.result.current.error).toBe("Failed to load file");

    const network = setup({
      "content.read": vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    });
    await waitFor(() => expect(network.result.current.loading).toBe(false), { timeout: 3000 });
    expect(network.result.current.notFound).toBe(false);
    expect(network.result.current.error).toBe("Unable to reach the service. Please refresh later");
  });
});

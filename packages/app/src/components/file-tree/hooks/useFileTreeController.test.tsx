import { act, renderHook, waitFor } from "@testing-library/react";
import { I18nProvider } from "@spherse/i18n/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateProjectFileQueries } from "../../../queries/content";
import { invalidateProjectSkillQueries } from "../../../queries/skills";
import { createMockProjectRpc, createMockResourceClient } from "../../../test/rpc";
import { useFileTreeController } from "./useFileTreeController";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

vi.mock("../../../queries/content", () => ({
  invalidateProjectFileQueries: vi.fn(async () => {}),
}));

vi.mock("../../../queries/skills", () => ({
  invalidateProjectSkillQueries: vi.fn(async () => {}),
}));

function makeFile(name: string): File {
  return new File(["content"], name, { type: "text/plain" });
}

function setup(onRenamed?: (from: string, to: string) => void) {
  const uploadFile = vi.fn<(dir: string, file: File) => Promise<{ path: string; bytes: number; renamed: boolean }>>();
  const renameContent = vi.fn<(from: string, to: string) => Promise<{ ok: boolean }>>();
  const touchContent = vi.fn<(path: string) => Promise<{ ok: boolean }>>();
  const mkdirContent = vi.fn<(path: string) => Promise<{ ok: boolean }>>();
  const rpc = createMockProjectRpc({
    "content.rename": ({ path, to }) => renameContent(path, to),
    "content.touch": ({ path }) => touchContent(path),
    "content.mkdir": ({ path }) => mkdirContent(path),
  });
  const resources = createMockResourceClient({ uploadFile });
  const utils = renderHook(
    ({ projectId }: { projectId: string }) =>
      useFileTreeController(rpc, resources, undefined, projectId, onRenamed),
    {
      initialProps: { projectId: "p1" },
      wrapper: ({ children }) => <I18nProvider locale="zh-CN">{children}</I18nProvider>,
    },
  );
  return { uploadFile, renameContent, touchContent, mkdirContent, ...utils };
}

describe("useFileTreeController uploadFiles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uploads every file to the target dir, invalidates queries, and expands the dir", async () => {
    const { result, uploadFile } = setup();
    uploadFile.mockImplementation(async (_dir, file) => ({
      path: `docs/${file.name}`,
      bytes: file.size,
      renamed: false,
    }));
    const a = makeFile("a.txt");
    const b = makeFile("b.md");

    await act(async () => {
      await result.current.uploadFiles("docs", [a, b]);
    });

    expect(uploadFile).toHaveBeenCalledTimes(2);
    expect(uploadFile).toHaveBeenNthCalledWith(1, "docs", a);
    expect(uploadFile).toHaveBeenNthCalledWith(2, "docs", b);
    expect(invalidateProjectFileQueries).toHaveBeenCalledWith("p1", "docs/a.txt");
    expect(invalidateProjectFileQueries).toHaveBeenCalledWith("p1", "docs/b.md");
    expect(toast.success).toHaveBeenCalledWith("已上传 2 个文件");
    expect(toast.info).not.toHaveBeenCalled();
    expect(result.current.expandedPaths.has("docs")).toBe(true);
  });

  it("reports server-side renames", async () => {
    const { result, uploadFile } = setup();
    uploadFile.mockResolvedValueOnce({ path: "note (1).txt", bytes: 1, renamed: true });
    await act(async () => {
      await result.current.uploadFiles("", [makeFile("note.txt")]);
    });
    expect(toast.info).toHaveBeenCalledWith("同名文件已自动重命名：note (1).txt");
  });

  it("continues after a failed upload and only invalidates successes", async () => {
    const { result, uploadFile } = setup();
    uploadFile.mockRejectedValueOnce(new Error("boom"));
    uploadFile.mockResolvedValueOnce({ path: "docs/ok.txt", bytes: 1, renamed: false });

    await act(async () => {
      await result.current.uploadFiles("docs", [makeFile("bad.txt"), makeFile("ok.txt")]);
    });

    expect(toast.error).toHaveBeenCalledWith("上传失败：boom");
    expect(invalidateProjectFileQueries).toHaveBeenCalledTimes(1);
    expect(invalidateProjectFileQueries).toHaveBeenCalledWith("p1", "docs/ok.txt");
    expect(toast.success).toHaveBeenCalledWith("已上传 1 个文件");
    await waitFor(() => expect(result.current.expandedPaths.has("docs")).toBe(true));
  });

  it("shows a hint and does nothing else for an empty file list", async () => {
    const { result, uploadFile } = setup();
    await act(async () => {
      await result.current.uploadFiles("docs", []);
    });
    expect(uploadFile).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("仅支持拖入文件，文件夹将被忽略");
  });
});

describe("useFileTreeController rename", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renames via the API, remaps expandedPaths, invalidates queries, and notifies onRenamed", async () => {
    const onRenamed = vi.fn();
    const { result, renameContent } = setup(onRenamed);
    renameContent.mockResolvedValue({ ok: true });

    act(() => {
      result.current.requestRename({ name: "old", path: "docs/old", type: "directory" });
    });
    expect(result.current.renaming?.path).toBe("docs/old");
    act(() => {
      result.current.toggleDir("docs/old/sub");
    });

    await act(async () => {
      await result.current.submitRename("new");
    });

    expect(renameContent).toHaveBeenCalledWith("docs/old", "docs/new");
    expect(invalidateProjectFileQueries).toHaveBeenCalledWith("p1", "docs/old");
    expect(invalidateProjectFileQueries).toHaveBeenCalledWith("p1", "docs/new");
    expect(onRenamed).toHaveBeenCalledWith("docs/old", "docs/new");
    expect(result.current.renaming).toBeNull();
    expect(result.current.expandedPaths.has("docs/new/sub")).toBe(true);
  });

  it("exits editing without an API call when the name is unchanged", async () => {
    const { result, renameContent } = setup();
    act(() => {
      result.current.requestRename({ name: "a.md", path: "docs/a.md", type: "file" });
    });
    await act(async () => {
      await result.current.submitRename("a.md");
    });
    expect(renameContent).not.toHaveBeenCalled();
    expect(result.current.renaming).toBeNull();
  });

  it("keeps editing and toasts on failure", async () => {
    const { result, renameContent } = setup();
    renameContent.mockRejectedValueOnce(new Error("boom"));
    act(() => {
      result.current.requestRename({ name: "a.md", path: "docs/a.md", type: "file" });
    });
    await act(async () => {
      await result.current.submitRename("b.md");
    });
    expect(renameContent).toHaveBeenCalledWith("docs/a.md", "docs/b.md");
    expect(toast.error).toHaveBeenCalledWith("重命名失败：boom");
    expect(result.current.renaming?.path).toBe("docs/a.md");
  });

  it("invalidates skill queries when renaming under .spherse/skills", async () => {
    const { result, renameContent } = setup();
    renameContent.mockResolvedValue({ ok: true });
    act(() => {
      result.current.requestRename({ name: "old", path: ".spherse/skills/old", type: "directory" });
    });
    await act(async () => {
      await result.current.submitRename("new");
    });
    expect(invalidateProjectSkillQueries).toHaveBeenCalledWith("p1");
  });

  it("ignores cancelRename and requestRename while a rename is in flight", async () => {
    let resolveRename!: (val: { ok: boolean }) => void;
    const { result, renameContent } = setup();
    renameContent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRename = resolve;
        }),
    );

    act(() => {
      result.current.requestRename({ name: "a.md", path: "docs/a.md", type: "file" });
    });

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.submitRename("b.md") as unknown as Promise<void>;
    });
    act(() => {
      result.current.cancelRename();
      result.current.requestRename({ name: "other.md", path: "docs/other.md", type: "file" });
    });
    expect(result.current.renaming?.path).toBe("docs/a.md");

    await act(async () => {
      resolveRename({ ok: true });
      await pending;
    });
    expect(result.current.renaming).toBeNull();
  });

  it("deduplicates submitCreate, ignores cancelCreate while in flight, and keeps editing on failure", async () => {
    let rejectTouch!: (err: Error) => void;
    const { result, touchContent } = setup();
    touchContent.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectTouch = reject;
        }),
    );

    act(() => {
      result.current.requestCreate({ name: "docs", path: "docs", type: "directory" }, "new-file");
    });

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.submitCreate("docs", "new-file", "note.md") as unknown as Promise<void>;
      void result.current.submitCreate("docs", "new-file", "note.md");
      result.current.cancelCreate();
    });

    expect(touchContent).toHaveBeenCalledTimes(1);
    expect(result.current.creating).toEqual({ parentPath: "docs", action: "new-file" });

    await act(async () => {
      rejectTouch(new Error("exists"));
      await pending;
    });
    expect(toast.error).toHaveBeenCalledWith("创建失败：exists");
    expect(result.current.creating).toEqual({ parentPath: "docs", action: "new-file" });
  });

  it("isolates in-flight rename and create settlements across projectId switches", async () => {
    let resolveRename!: (val: { ok: boolean }) => void;
    let resolveTouch!: (val: { ok: boolean }) => void;
    const onRenamed = vi.fn();
    const { result, rerender, renameContent, touchContent } = setup(onRenamed);

    renameContent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRename = resolve;
        }),
    );
    touchContent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTouch = resolve;
        }),
    );

    act(() => {
      result.current.requestRename({ name: "a.md", path: "docs/a.md", type: "file" });
      result.current.requestCreate({ name: "docs", path: "docs", type: "directory" }, "new-file");
    });

    let pendingRename!: Promise<void>;
    let pendingCreate!: Promise<void>;
    act(() => {
      pendingRename = result.current.submitRename("b.md") as unknown as Promise<void>;
      pendingCreate = result.current.submitCreate("docs", "new-file", "x.md") as unknown as Promise<void>;
    });

    rerender({ projectId: "p2" });
    expect(result.current.renaming).toBeNull();
    expect(result.current.creating).toBeNull();

    act(() => {
      result.current.requestRename({ name: "p2.md", path: "p2.md", type: "file" });
    });
    expect(result.current.renaming?.path).toBe("p2.md");

    await act(async () => {
      resolveRename({ ok: true });
      resolveTouch({ ok: true });
      await Promise.all([pendingRename, pendingCreate]);
    });

    expect(onRenamed).not.toHaveBeenCalled();
    expect(invalidateProjectFileQueries).not.toHaveBeenCalled();
    expect(result.current.renaming?.path).toBe("p2.md");
  });

  it("does not clear a subsequent same-project in-flight lock when a previous invalidation settles", async () => {
    let releaseFirstInvalidation!: () => void;
    let resolveSecondRename!: (val: { ok: boolean }) => void;
    vi.mocked(invalidateProjectFileQueries).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseFirstInvalidation = resolve;
        }),
    );

    const { result, renameContent } = setup();
    renameContent
      .mockResolvedValueOnce({ ok: true })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecondRename = resolve;
          }),
      );

    act(() => {
      result.current.requestRename({ name: "a.md", path: "docs/a.md", type: "file" });
    });
    let firstPending!: Promise<void>;
    await act(async () => {
      firstPending = result.current.submitRename("a2.md") as unknown as Promise<void>;
      await Promise.resolve();
    });
    expect(result.current.renaming).toBeNull();

    act(() => {
      result.current.requestRename({ name: "b.md", path: "docs/b.md", type: "file" });
    });
    let secondPending!: Promise<void>;
    act(() => {
      secondPending = result.current.submitRename("b2.md") as unknown as Promise<void>;
    });

    await act(async () => {
      releaseFirstInvalidation();
      await firstPending;
    });

    act(() => {
      result.current.cancelRename();
    });
    expect(result.current.renaming?.path).toBe("docs/b.md");

    await act(async () => {
      resolveSecondRename({ ok: true });
      await secondPending;
    });
    expect(result.current.renaming).toBeNull();
  });
});

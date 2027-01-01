import type { Locale } from "@spherse/i18n";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { MAX_BROWSER_FILE_ATTACHMENT_BYTES, MAX_FILE_ATTACHMENT_BYTES } from "@spherse/contracts";
import { renderWithProviders } from "../../test/render";
import { createMockProjectRpc, createMockResourceClient } from "../../test/rpc";
import { stubMatchMedia, type MatchMediaController } from "../../test/match-media";
import { Composer } from "./Composer";
import { compressImage } from "./utils/compress-image";
import {
  purgeSessionDrafts,
  resetPurgedSessionDraftsForTest,
  sessionDraftStorageKey,
} from "../../lib/localstorage/chat-drafts";
import type { SendableAttachment } from "./types";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const uploadAttachment = vi.fn();
const deleteAttachment = vi.fn();
const mockRpc = createMockProjectRpc({
  "attachments.delete": async ({ path }) => {
    await deleteAttachment(path);
    return { ok: true as const };
  },
});
const mockResources = createMockResourceClient({
  uploadAttachment,
  uploadAttachedImage: uploadAttachment,
  getPreviewUrl: (path: string) => `http://localhost:5173/api/projects/p1/preview/${path}`,
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockRpc,
  useResourceClient: () => mockResources,
  useConnection: () => ({ baseUrl: "http://localhost:5173", accessToken: null }),
}));

vi.mock("./utils/compress-image", () => ({
  compressImage: vi.fn(),
}));

let user: ReturnType<typeof userEvent.setup>;
let mockedWidth = 800;
const resizeCallbacks = new Set<ResizeObserverCallback>();
const originalResizeObserver = globalThis.ResizeObserver;

class MockResizeObserver implements ResizeObserver {
  private callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe() {
    resizeCallbacks.add(this.callback);
  }
  unobserve() {}
  disconnect() {
    resizeCallbacks.delete(this.callback);
  }
}

function setContainerWidth(width: number) {
  mockedWidth = width;
  act(() => {
    for (const cb of resizeCallbacks) {
      cb([], {} as ResizeObserver);
    }
  });
}

beforeEach(() => {
  user = userEvent.setup();
  mockedWidth = 800;
  resizeCallbacks.clear();
  globalThis.ResizeObserver = MockResizeObserver;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
    width: mockedWidth,
    height: 100,
    top: 0,
    left: 0,
    right: mockedWidth,
    bottom: 100,
    x: 0,
    y: 0,
    toJSON: () => {},
  }));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  resizeCallbacks.clear();
  globalThis.ResizeObserver = originalResizeObserver;
  vi.restoreAllMocks();
});

interface ComposerProps {
  streaming?: boolean;
  loading?: boolean;
  locale?: Locale;
  sessionId?: string;
}

function renderComposer(props: ComposerProps) {
  const onSend = vi.fn(() => true);
  const onAbort = vi.fn();
  const view = renderWithProviders(
    <Composer
      streaming={props.streaming ?? false}
      loading={props.loading ?? false}
      sessionId={props.sessionId ?? "session-1"}
      onSend={onSend}
      onAbort={onAbort}
    />,
    { locale: props.locale },
  );
  return { onSend, onAbort, view };
}

function rerenderComposer(
  view: ReturnType<typeof renderComposer>["view"],
  props: ComposerProps,
  onSend: (message: string, attachments?: SendableAttachment[]) => boolean,
  onAbort: () => void,
) {
  view.rerender(
    <Composer
      streaming={props.streaming ?? false}
      loading={props.loading ?? false}
      sessionId="session-1"
      onSend={onSend}
      onAbort={onAbort}
    />,
  );
}

function mockPointerCoarse(matches: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(((query: string) => ({
    matches: query.includes("coarse") && matches,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia);
}

describe("Composer input availability", () => {
  it("keeps the textarea enabled while the agent is streaming", () => {
    renderComposer({ streaming: true });
    expect(screen.getByRole("textbox")).toBeEnabled();
  });

  it("accepts typed text while streaming and preserves it as a draft", async () => {
    const { view, onSend, onAbort } = renderComposer({ streaming: true });
    await user.type(screen.getByRole("textbox"), "继续执行");
    expect(screen.getByRole("textbox")).toHaveValue("继续执行");

    rerenderComposer(view, { streaming: false }, onSend, onAbort);
    expect(screen.getByRole("textbox")).toHaveValue("继续执行");
  });

  it("does not send the draft on Enter while streaming", async () => {
    const { onSend } = renderComposer({ streaming: true });
    await user.type(screen.getByRole("textbox"), "流式期间输入{Enter}");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("sends the draft typed during streaming once streaming ends", async () => {
    const { onSend, onAbort, view } = renderComposer({ streaming: true });
    await user.type(screen.getByRole("textbox"), "流式期间输入");

    rerenderComposer(view, { streaming: false }, onSend, onAbort);
    expect(screen.getByRole("button", { name: "发送" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("流式期间输入", undefined);
  });

  it("swaps the send button for the abort button while streaming and aborts on click", async () => {
    const { onAbort } = renderComposer({ streaming: true });
    expect(screen.queryByRole("button", { name: "发送" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "停止" }));
    expect(onAbort).toHaveBeenCalledTimes(1);
  });

  it("still disables the textarea while session history is loading", () => {
    renderComposer({ loading: true });
    expect(screen.getByRole("textbox")).toBeDisabled();
  });

  it("keeps the textarea disabled when streaming and loading are both true", () => {
    renderComposer({ streaming: true, loading: true });
    expect(screen.getByRole("textbox")).toBeDisabled();
  });
});

describe("Composer draft caret and focus", () => {
  it("restores the draft with the caret at the end after leaving and returning", async () => {
    const draft = "First line\nSecond line";
    const { view } = renderComposer({});
    await user.type(screen.getByRole("textbox"), "First line{Shift>}{Enter}{/Shift}Second line");
    view.unmount();

    renderComposer({});
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    expect(textarea).toHaveValue(draft);
    expect(textarea).toHaveFocus();
    expect(textarea.selectionStart).toBe(draft.length);
    expect(textarea.selectionEnd).toBe(draft.length);

    await user.keyboard(" appended");
    expect(textarea).toHaveValue(`${draft} appended`);
  });

  it("restores focus across a loading toggle while focused, but does not steal focus on reconnect after explicit blur", () => {
    const draft = "Saved draft";
    localStorage.setItem("spherse:draft:session-1", draft);
    const { view, onSend, onAbort } = renderComposer({ loading: true });

    rerenderComposer(view, { loading: false }, onSend, onAbort);
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    expect(textarea).toHaveFocus();
    expect(textarea.selectionStart).toBe(draft.length);
    expect(textarea.selectionEnd).toBe(draft.length);

    rerenderComposer(view, { loading: true }, onSend, onAbort);
    expect(textarea).toBeDisabled();
    rerenderComposer(view, { loading: false }, onSend, onAbort);
    expect(textarea).toHaveFocus();

    textarea.blur();
    expect(textarea).not.toHaveFocus();
    rerenderComposer(view, { loading: true }, onSend, onAbort);
    rerenderComposer(view, { loading: false }, onSend, onAbort);
    expect(textarea).not.toHaveFocus();
  });

  it("does not steal focus when streaming finishes", () => {
    const { view, onSend, onAbort } = renderComposer({ streaming: true });
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    textarea.blur();
    expect(textarea).not.toHaveFocus();

    rerenderComposer(view, { streaming: false }, onSend, onAbort);
    expect(textarea).not.toHaveFocus();
  });

  it("does not auto-focus on coarse pointer (touch) devices", () => {
    mockPointerCoarse(true);
    renderComposer({ streaming: false });
    expect(screen.getByRole("textbox")).not.toHaveFocus();
  });

  it("preserves the user's selection when streaming ends", async () => {
    const { view, onSend, onAbort } = renderComposer({ streaming: true });
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    await user.type(textarea, "Editing a draft");
    textarea.setSelectionRange(2, 5);

    rerenderComposer(view, {}, onSend, onAbort);
    expect(textarea.selectionStart).toBe(2);
    expect(textarea.selectionEnd).toBe(5);
  });

  it("does not steal focus from another focused input when loading finishes", () => {
    const externalInput = document.createElement("input");
    document.body.appendChild(externalInput);
    try {
      const { view, onSend, onAbort } = renderComposer({ loading: true });
      externalInput.focus();
      expect(externalInput).toHaveFocus();

      rerenderComposer(view, { loading: false }, onSend, onAbort);
      expect(externalInput).toHaveFocus();
      expect(within(view.container).getByRole("textbox")).not.toHaveFocus();
    } finally {
      externalInput.remove();
    }
  });

  it("does not steal focus from an already-focused input on initial mount with loading=false", () => {
    const setSelectionRangeSpy = vi.spyOn(HTMLTextAreaElement.prototype, "setSelectionRange");
    const externalInput = document.createElement("input");
    document.body.appendChild(externalInput);
    try {
      externalInput.focus();
      expect(externalInput).toHaveFocus();

      const { view } = renderComposer({ loading: false });
      expect(externalInput).toHaveFocus();
      expect(within(view.container).getByRole("textbox")).not.toHaveFocus();
      expect(setSelectionRangeSpy).not.toHaveBeenCalled();
    } finally {
      externalInput.remove();
    }
  });

  it("still auto-focuses the composer when focus is on a non-editable button", () => {
    const sidebarButton = document.createElement("button");
    document.body.appendChild(sidebarButton);
    try {
      const { view, onSend, onAbort } = renderComposer({ loading: true });
      sidebarButton.focus();
      expect(sidebarButton).toHaveFocus();

      rerenderComposer(view, { loading: false }, onSend, onAbort);
      expect(screen.getByRole("textbox")).toHaveFocus();
    } finally {
      sidebarButton.remove();
    }
  });
});

describe("Composer enter key behavior", () => {
  it("sends the draft on Enter with a fine pointer", async () => {
    mockPointerCoarse(false);
    const { onSend } = renderComposer({ streaming: false });
    await user.type(screen.getByRole("textbox"), "hello world{Enter}");
    expect(onSend).toHaveBeenCalledWith("hello world", undefined);
    expect(screen.getByRole("textbox")).toHaveAttribute("enterkeyhint", "send");
  });

  it("inserts a newline instead of sending on touch keyboards", async () => {
    mockPointerCoarse(true);
    const { onSend } = renderComposer({ streaming: false });
    await user.type(screen.getByRole("textbox"), "第一行{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox")).toHaveValue("第一行\n");
    expect(screen.getByRole("textbox")).toHaveAttribute("enterkeyhint", "enter");
  });

  it("still sends from the send button on touch keyboards", async () => {
    mockPointerCoarse(true);
    const { onSend } = renderComposer({ streaming: false });
    await user.type(screen.getByRole("textbox"), "touch draft");
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("touch draft", undefined);
  });
});

describe("Composer container-width layout", () => {
  it("renders a compact capsule layout with 36px height in narrow containers (<560px)", async () => {
    mockedWidth = 420;
    const { onSend } = renderComposer({ streaming: false });

    const composer = document.querySelector("[data-chat-composer]");
    expect(composer?.className).toContain("bg-transparent");
    expect(composer?.className).toContain("safe-area-inset-bottom");
    expect(composer?.className).toContain("safe-area-inset-left");
    expect(composer?.className).toContain("@[560px]/chat:bg-background");

    const inputFrame = document.querySelector("[data-chat-composer-input]");
    expect(inputFrame?.className).toContain("rounded-2xl");
    expect(inputFrame?.className).toContain("@[560px]/chat:rounded-lg");

    expect(screen.getByRole("textbox")).toHaveStyle({ height: "36px" });
    expect(screen.getByRole("button", { name: "附加文件或图片" })).toBeInTheDocument();

    await user.type(screen.getByRole("textbox"), "窄容器输入");
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("窄容器输入", undefined);
  });

  it("uses the 56px desktop height in wide containers (>=560px)", () => {
    mockedWidth = 800;
    renderComposer({ streaming: false });
    expect(screen.getByRole("textbox")).toHaveStyle({ height: "56px" });
  });

  it("recomputes textarea height when the container resizes across the 560px breakpoint", () => {
    mockedWidth = 420;
    renderComposer({ streaming: false });
    expect(screen.getByRole("textbox")).toHaveStyle({ height: "36px" });

    setContainerWidth(720);
    expect(screen.getByRole("textbox")).toHaveStyle({ height: "56px" });

    setContainerWidth(420);
    expect(screen.getByRole("textbox")).toHaveStyle({ height: "36px" });
  });

  it("derives height bounds from computed line-height and vertical padding under scaled root rem", () => {
    const realGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((elt, pseudoElt) => {
      const computed = realGetComputedStyle(elt, pseudoElt);
      if (!(elt instanceof HTMLTextAreaElement)) return computed;
      return new Proxy(computed, {
        get(target, prop, receiver) {
          if (prop === "lineHeight") return "22.5px";
          if (prop === "fontSize") return "15.75px";
          if (prop === "paddingTop" || prop === "paddingBottom") return "9px";
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });

    mockedWidth = 420;
    renderComposer({ streaming: false });
    expect(screen.getByRole("textbox")).toHaveStyle({ height: "40.5px" });

    setContainerWidth(720);
    expect(screen.getByRole("textbox")).toHaveStyle({ height: "63px" });
  });

  it("respects explicit zero padding and estimates normal line-height from computed font-size", () => {
    const realGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((elt, pseudoElt) => {
      const computed = realGetComputedStyle(elt, pseudoElt);
      if (!(elt instanceof HTMLTextAreaElement)) return computed;
      return new Proxy(computed, {
        get(target, prop, receiver) {
          if (prop === "lineHeight") return "normal";
          if (prop === "fontSize") return "16px";
          if (prop === "paddingTop" || prop === "paddingBottom") return "0px";
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });

    mockedWidth = 420;
    renderComposer({ streaming: false });
    expect(screen.getByRole("textbox")).toHaveStyle({ height: "20px" });
  });

  it("recomputes height when viewport media query changes at a fixed container width and honors scaled expand threshold", async () => {
    const mm = stubMatchMedia({ "(max-width: 767px)": false, "(pointer: coarse)": true });
    let scaled = false;
    const realGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((elt, pseudoElt) => {
      const computed = realGetComputedStyle(elt, pseudoElt);
      if (!(elt instanceof HTMLTextAreaElement)) return computed;
      return new Proxy(computed, {
        get(target, prop, receiver) {
          if (prop === "lineHeight") return scaled ? "22.5px" : "20px";
          if (prop === "fontSize") return scaled ? "15.75px" : "14px";
          if (prop === "paddingTop" || prop === "paddingBottom") return scaled ? "9px" : "8px";
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });

    try {
      mockedWidth = 420;
      renderComposer({ streaming: false });
      const textarea = screen.getByRole("textbox");
      expect(textarea).toHaveStyle({ height: "36px" });

      let mockedScrollHeight = 89;
      Object.defineProperty(textarea, "scrollHeight", {
        configurable: true,
        get: () => mockedScrollHeight,
      });

      scaled = true;
      act(() => {
        mm.setViewport("narrow");
      });
      expect(textarea).toHaveStyle({ height: "89px" });
      expect(screen.queryByRole("button", { name: "展开" })).not.toBeInTheDocument();

      mockedScrollHeight = 90;
      await user.type(textarea, "a");
      expect(screen.getByRole("button", { name: "展开" })).toBeInTheDocument();
    } finally {
      mm.restore();
    }
  });
});

describe("Composer attachment pipeline", () => {
  function hiddenFileInput(): HTMLInputElement {
    const input = document.querySelector('input[type="file"]');
    if (!input) throw new Error("file input not found");
    return input as HTMLInputElement;
  }

  beforeEach(() => {
    vi.mocked(compressImage).mockReset();
    uploadAttachment.mockReset();
    deleteAttachment.mockReset().mockResolvedValue(undefined);
    vi.mocked(toast.error).mockClear();
  });

  it("runs the compress -> upload pipeline, disables send while busy and passes the image array through onSend", async () => {
    let releaseCompress!: (value: { blob: Blob; width: number; height: number; mimeType: "image/jpeg" }) => void;
    vi.mocked(compressImage).mockImplementation(
      () => new Promise((resolve) => (releaseCompress = resolve)),
    );
    uploadAttachment.mockResolvedValue({
      type: "image",
      path: ".spherse/attachments/img-1.jpg",
      mimeType: "image/jpeg",
      bytes: 10,
    });

    const { onSend } = renderComposer({ streaming: false });
    await user.type(screen.getByRole("textbox"), "with picture");

    const file = new File(["raw"], "pic.png", { type: "image/png" });
    await user.upload(hiddenFileInput(), file);

    expect(compressImage).toHaveBeenCalledWith(file);
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();

    releaseCompress({ blob: new Blob(["compressed"]), width: 800, height: 600, mimeType: "image/jpeg" });
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(uploadAttachment).toHaveBeenCalledWith(expect.any(Blob), {
      kind: "image",
      width: 800,
      height: 600,
    });
    expect(onSend).toHaveBeenCalledWith("with picture", [
      expect.objectContaining({
        type: "image",
        path: ".spherse/attachments/img-1.jpg",
        mimeType: "image/jpeg",
        width: 800,
        height: 600,
      }),
    ]);
  });

  it("deletes the uploaded attachment on remove", async () => {
    vi.mocked(compressImage).mockResolvedValue({ blob: new Blob(["c"]), width: 10, height: 10, mimeType: "image/jpeg" });
    uploadAttachment.mockResolvedValue({
      type: "image",
      path: ".spherse/attachments/img-2.jpg",
      mimeType: "image/jpeg",
      bytes: 1,
    });

    renderComposer({ streaming: false });
    await user.upload(hiddenFileInput(), new File(["x"], "p.png", { type: "image/png" }));
    await vi.waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(1));
    await screen.findByRole("button", { name: "移除附件" });

    await user.click(screen.getByRole("button", { name: "移除附件" }));

    expect(deleteAttachment).toHaveBeenCalledWith(".spherse/attachments/img-2.jpg");
    expect(screen.queryByRole("button", { name: "移除附件" })).not.toBeInTheDocument();
  });

  it("surfaces attach failures via the i18n toast and recovers", async () => {
    vi.mocked(compressImage).mockRejectedValue(new Error("too large"));
    const { onSend } = renderComposer({ streaming: false });
    await user.type(screen.getByRole("textbox"), "draft");

    await user.upload(hiddenFileInput(), new File(["x"], "p.png", { type: "image/png" }));

    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(vi.mocked(toast.error).mock.calls.at(-1)![0]).toContain("添加图片失败");
    expect(uploadAttachment).not.toHaveBeenCalled();

    expect(screen.getByRole("button", { name: "发送" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("draft", undefined);
  });

  it("appends multiple attachments (image + file) and cleans up all unsent attachments on unmount", async () => {
    vi.mocked(compressImage).mockResolvedValue({
      blob: new Blob(["c"], { type: "image/webp" }),
      width: 64,
      height: 64,
      mimeType: "image/webp",
    });
    uploadAttachment
      .mockResolvedValueOnce({
        type: "image",
        path: ".spherse/attachments/first.webp",
        mimeType: "image/webp",
        bytes: 1,
      })
      .mockResolvedValueOnce({
        type: "file",
        path: ".spherse/attachments/second.pdf",
        mimeType: "application/pdf",
        name: "spec.pdf",
        bytes: 8,
      });

    const { view } = renderComposer({ streaming: false });
    await user.upload(hiddenFileInput(), new File(["a"], "a.png", { type: "image/png" }));
    await user.upload(hiddenFileInput(), new File(["%PDF-1.7"], "spec.pdf", { type: "application/pdf" }));
    await vi.waitFor(() => expect(screen.getAllByRole("button", { name: "移除附件" })).toHaveLength(2));
    expect(screen.getByText("spec.pdf")).toBeInTheDocument();

    view.unmount();
    expect(deleteAttachment).toHaveBeenCalledWith(".spherse/attachments/first.webp");
    expect(deleteAttachment).toHaveBeenCalledWith(".spherse/attachments/second.pdf");
  });

  it("does not delete attachment on unmount after it has been sent", async () => {
    vi.mocked(compressImage).mockResolvedValue({
      blob: new Blob(["c"], { type: "image/webp" }),
      width: 64,
      height: 64,
      mimeType: "image/webp",
    });
    uploadAttachment.mockResolvedValue({
      type: "image",
      path: ".spherse/attachments/sent.webp",
      mimeType: "image/webp",
      bytes: 1,
    });

    const { onSend, view } = renderComposer({ streaming: false });
    await user.type(screen.getByRole("textbox"), "send this");
    await user.upload(hiddenFileInput(), new File(["a"], "a.png", { type: "image/png" }));
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("send this", [
      expect.objectContaining({
        type: "image",
        path: ".spherse/attachments/sent.webp",
        mimeType: "image/webp",
      }),
    ]);

    view.unmount();
    expect(deleteAttachment).not.toHaveBeenCalled();
  });

  it("allows attachment-only send with a non-image file without requiring text", async () => {
    uploadAttachment.mockResolvedValue({
      type: "file",
      path: ".spherse/attachments/doc.pdf",
      mimeType: "application/pdf",
      name: "doc.pdf",
      bytes: 8,
    });

    const { onSend } = renderComposer({ streaming: false });
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();

    await user.upload(hiddenFileInput(), new File(["%PDF-1.7"], "doc.pdf", { type: "application/pdf" }));
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("", [
      {
        type: "file",
        path: ".spherse/attachments/doc.pdf",
        mimeType: "application/pdf",
        name: "doc.pdf",
        size: 8,
      },
    ]);
  });

  it("supports drag-and-drop file upload while skipping directory entries", async () => {
    uploadAttachment.mockResolvedValue({
      type: "file",
      path: ".spherse/attachments/dropped.csv",
      mimeType: "text/csv",
      name: "data.csv",
      bytes: 5,
    });

    renderComposer({ streaming: false });
    const composer = document.querySelector("[data-chat-composer]")!;
    const csvFile = new File(["a,b\n1"], "data.csv", { type: "text/csv" });
    const dirFile = new File(["x"], "folder", { type: "" });

    fireEvent.drop(composer, {
      dataTransfer: {
        types: ["Files"],
        files: [csvFile, dirFile],
        items: [
          {
            kind: "file",
            getAsFile: () => csvFile,
            webkitGetAsEntry: () => ({ isDirectory: false }),
          },
          {
            kind: "file",
            getAsFile: () => dirFile,
            webkitGetAsEntry: () => ({ isDirectory: true }),
          },
        ],
      },
    });

    await vi.waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(1));
    expect(uploadAttachment).toHaveBeenCalledWith(csvFile, { kind: "file", filename: "data.csv" });
  });

  it("attaches pasted images but ignores synthesized Office/Excel screenshots alongside text/plain + text/html", async () => {
    vi.mocked(compressImage).mockResolvedValue({
      blob: new Blob(["c"]),
      width: 10,
      height: 10,
      mimeType: "image/jpeg",
    });
    uploadAttachment.mockResolvedValue({
      type: "image",
      path: ".spherse/attachments/pasted.jpg",
      mimeType: "image/jpeg",
      bytes: 1,
    });

    renderComposer({ streaming: false });
    const textarea = screen.getByRole("textbox");
    const imgFile = new File(["raw"], "cell.png", { type: "image/png" });

    fireEvent.paste(textarea, {
      clipboardData: {
        types: ["text/plain", "text/html", "Files"],
        files: [imgFile],
        items: [{ kind: "file", type: "image/png", getAsFile: () => imgFile }],
        getData: (type: string) => (type === "text/plain" ? "cell" : type === "text/html" ? "<table></table>" : ""),
      },
    });
    expect(compressImage).not.toHaveBeenCalled();

    const finderPaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(finderPaste, "clipboardData", {
      value: {
        types: ["text/plain", "Files"],
        files: [imgFile],
        items: [{ kind: "file", type: "image/png", getAsFile: () => imgFile }],
        getData: (type: string) => (type === "text/plain" ? "cell.png" : ""),
      },
    });
    textarea.dispatchEvent(finderPaste);
    expect(finderPaste.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(1));
  });

  it("deletes a removed in-flight attachment and suppresses ghost errors even if the user sends before upload settles", async () => {
    let resolveSecond!: (res: { type: "file"; path: string; mimeType: string; name: string; bytes: number }) => void;
    uploadAttachment
      .mockResolvedValueOnce({
        type: "file",
        path: ".spherse/attachments/first.pdf",
        mimeType: "application/pdf",
        name: "first.pdf",
        bytes: 4,
      })
      .mockImplementationOnce(
        () => new Promise((resolve) => (resolveSecond = resolve)),
      );

    const { onSend } = renderComposer({ streaming: false });
    await user.upload(hiddenFileInput(), [
      new File(["aaaa"], "first.pdf", { type: "application/pdf" }),
      new File(["bbbb"], "second.pdf", { type: "application/pdf" }),
    ]);

    await vi.waitFor(() => expect(screen.getAllByRole("button", { name: "移除附件" })).toHaveLength(2));
    await user.click(screen.getAllByRole("button", { name: "移除附件" })[1]);
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("", [
      expect.objectContaining({ path: ".spherse/attachments/first.pdf" }),
    ]);

    resolveSecond({
      type: "file",
      path: ".spherse/attachments/orphan-second.pdf",
      mimeType: "application/pdf",
      name: "second.pdf",
      bytes: 4,
    });
    await vi.waitFor(() =>
      expect(deleteAttachment).toHaveBeenCalledWith(".spherse/attachments/orphan-second.pdf"),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("ignores drag-and-drop uploads while session history is loading", () => {
    renderComposer({ loading: true });
    const composer = document.querySelector("[data-chat-composer]")!;
    const csvFile = new File(["a,b\n1"], "data.csv", { type: "text/csv" });
    fireEvent.drop(composer, {
      dataTransfer: {
        types: ["Files"],
        files: [csvFile],
        items: [{ kind: "file", getAsFile: () => csvFile }],
      },
    });
    expect(uploadAttachment).not.toHaveBeenCalled();
  });

  it("rejects empty files and files over 100 MiB with localized toasts", async () => {
    renderComposer({ streaming: false });
    const emptyFile = new File([], "empty.txt", { type: "text/plain" });
    await user.upload(hiddenFileInput(), emptyFile);
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("empty.txt"));
    expect(uploadAttachment).not.toHaveBeenCalled();

    const oversized = new File(["x"], "huge.pdf", { type: "application/pdf" });
    Object.defineProperty(oversized, "size", { value: MAX_FILE_ATTACHMENT_BYTES + 1 });
    await user.upload(hiddenFileInput(), oversized);
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("huge.pdf"));
    expect(uploadAttachment).not.toHaveBeenCalled();

    const originalLimit = mockResources.maxFileAttachmentBytes;
    (mockResources as { maxFileAttachmentBytes: number }).maxFileAttachmentBytes =
      MAX_BROWSER_FILE_ATTACHMENT_BYTES;
    try {
      cleanup();
      renderComposer({ streaming: false });
      vi.mocked(toast.error).mockClear();
      const overBrowserLimit = new File(["x"], "browser-huge.pdf", { type: "application/pdf" });
      Object.defineProperty(overBrowserLimit, "size", { value: MAX_BROWSER_FILE_ATTACHMENT_BYTES + 1 });
      await user.upload(hiddenFileInput(), overBrowserLimit);
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("20.0 MB"));
      expect(uploadAttachment).not.toHaveBeenCalled();
    } finally {
      (mockResources as { maxFileAttachmentBytes: number }).maxFileAttachmentBytes = originalLimit;
    }
  });

  it("cleans up an in-flight uploaded attachment if unmounted before upload resolves", async () => {
    vi.mocked(compressImage).mockResolvedValue({
      blob: new Blob(["c"], { type: "image/jpeg" }),
      width: 64,
      height: 64,
      mimeType: "image/jpeg",
    });
    let resolveUpload!: (res: { type: "image"; path: string; mimeType: string; bytes: number }) => void;
    uploadAttachment.mockImplementation(
      () => new Promise((resolve) => (resolveUpload = resolve)),
    );

    const { view } = renderComposer({ streaming: false });
    await user.upload(hiddenFileInput(), new File(["a"], "a.png", { type: "image/png" }));
    await vi.waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(1));

    view.unmount();
    resolveUpload({ type: "image", path: ".spherse/attachments/in-flight.jpg", mimeType: "image/jpeg", bytes: 1 });

    await vi.waitFor(() =>
      expect(deleteAttachment).toHaveBeenCalledWith(".spherse/attachments/in-flight.jpg"),
    );
  });

  it("cleans up unsent draft attachment and resets state when sessionId changes", async () => {
    vi.mocked(compressImage).mockResolvedValue({
      blob: new Blob(["c"], { type: "image/jpeg" }),
      width: 64,
      height: 64,
      mimeType: "image/jpeg",
    });
    uploadAttachment.mockResolvedValue({
      type: "image",
      path: ".spherse/attachments/draft-session-1.jpg",
      mimeType: "image/jpeg",
      bytes: 1,
    });

    const { view, onSend, onAbort } = renderComposer({ streaming: false });
    await user.upload(hiddenFileInput(), new File(["a"], "a.png", { type: "image/png" }));
    await vi.waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(1));
    await screen.findByRole("button", { name: "移除附件" });

    view.rerender(
      <Composer
        streaming={false}
        loading={false}
        sessionId="session-2"
        onSend={onSend}
        onAbort={onAbort}
      />,
    );

    await vi.waitFor(() =>
      expect(deleteAttachment).toHaveBeenCalledWith(".spherse/attachments/draft-session-1.jpg"),
    );
    expect(screen.queryByRole("button", { name: "移除附件" })).not.toBeInTheDocument();
  });
});

describe("Composer responsive placeholder", () => {
  let mm: MatchMediaController;

  beforeEach(() => {
    mm = stubMatchMedia({ "(max-width: 767px)": false, "(pointer: coarse)": false });
  });

  afterEach(() => {
    cleanup();
    mm.restore();
  });

  it("shows the full placeholder with newline shortcut hint in wide containers with fine pointer", () => {
    mockedWidth = 800;
    renderComposer({});
    expect(screen.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      "输入消息... (Shift+Enter 换行)",
    );
  });

  it("switches between compact and full placeholder across the 560px container breakpoint", () => {
    mockedWidth = 559;
    renderComposer({});
    expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "输入消息...");

    setContainerWidth(560);
    expect(screen.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      "输入消息... (Shift+Enter 换行)",
    );

    setContainerWidth(559);
    expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "输入消息...");
  });

  it("uses the compact placeholder on narrow viewports even when the container is wide", () => {
    mockedWidth = 800;
    mm.setViewport("narrow");
    renderComposer({});
    expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "输入消息...");

    act(() => {
      mm.setViewport("wide");
    });
    expect(screen.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      "输入消息... (Shift+Enter 换行)",
    );
  });

  it("uses the compact placeholder on coarse pointer devices even on wide viewports and containers", () => {
    mockedWidth = 800;
    mm.setPointer("coarse");
    renderComposer({});
    expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "输入消息...");

    act(() => {
      mm.setPointer("fine");
    });
    expect(screen.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      "输入消息... (Shift+Enter 换行)",
    );
  });

  it("falls back to viewport and pointer when container width is 0", () => {
    mockedWidth = 0;
    renderComposer({});
    expect(screen.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      "输入消息... (Shift+Enter 换行)",
    );

    act(() => {
      mm.setViewport("narrow");
    });
    expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "输入消息...");

    act(() => {
      mm.setViewport("wide");
      mm.setPointer("coarse");
    });
    expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "输入消息...");
  });

  it("renders localized compact and full placeholders in English", () => {
    mockedWidth = 420;
    renderComposer({ locale: "en" });
    expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "Type a message...");

    setContainerWidth(800);
    expect(screen.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      "Type a message... (Shift+Enter for new line)",
    );
  });

  it("blocks debounced and unmount draft writes after purgeSessionDrafts, then allows drafts again on remount", () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    resetPurgedSessionDraftsForTest();
    try {
      const first = renderComposer({ sessionId: "sess-purge" });
      const box = screen.getByRole("textbox");
      fireEvent.change(box, { target: { value: "unsent draft" } });

      purgeSessionDrafts(["sess-purge"]);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(localStorage.getItem(sessionDraftStorageKey("sess-purge"))).toBeNull();

      first.view.unmount();
      expect(localStorage.getItem(sessionDraftStorageKey("sess-purge"))).toBeNull();

      const second = renderComposer({ sessionId: "sess-purge" });
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "restored session draft" } });
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(localStorage.getItem(sessionDraftStorageKey("sess-purge"))).toBe(
        "restored session draft",
      );
      second.view.unmount();
    } finally {
      vi.useRealTimers();
      resetPurgedSessionDraftsForTest();
    }
  });
});

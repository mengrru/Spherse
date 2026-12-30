import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_FILE_ATTACHMENT_BYTES } from "@spherse/contracts";
import { useI18n } from "@spherse/i18n/react";
import { toast } from "sonner";
import { Button } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import {
  ChevronsDownIcon,
  ChevronsUpIcon,
  PaperclipIcon,
  SendIcon,
  SquareIcon,
} from "lucide-react";
import type { DraftAttachment, SendableAttachment } from "./types";
import { compressImage } from "./utils/compress-image";
import {
  extractDroppedFiles,
  extractPastedFiles,
  formatAttachmentBytes,
  isCompressibleImageFile,
} from "./utils/attachments";
import { AttachmentBar } from "./AttachmentBar";
import { useProjectCtx } from "../../context/project-context";
import { useProjectRpc, useResourceClient } from "../../lib/use-connection";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";
import { usePointer } from "../../hooks/use-pointer";
import { useViewport } from "../../hooks/use-viewport";
import { useElementWidth } from "../../hooks/use-element-width";
import type { ProjectRpcClient } from "../../lib/rpc/typed";

const CHAT_NARROW_BREAKPOINT = 560;
const DEFAULT_LINE_HEIGHT = 20;
const DEFAULT_PADDING_Y = 16;
const MAX_CONCURRENT_UPLOADS = 2;

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    return true;
  }
  if (el instanceof HTMLElement) {
    if (el.isContentEditable) return true;
    const attr = el.getAttribute("contenteditable")?.toLowerCase();
    return attr === "" || attr === "true" || attr === "plaintext-only";
  }
  return false;
}

function parsePx(value: string): number | null {
  if (!value.endsWith("px")) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function readTextareaMetrics(textarea: HTMLTextAreaElement): { lineHeight: number; paddingY: number } {
  const style = window.getComputedStyle(textarea);
  const parsedLineHeight = parsePx(style.lineHeight);
  const parsedFontSize = parsePx(style.fontSize);
  const hasStyledFont =
    (parsedLineHeight !== null && parsedLineHeight > 0) ||
    (parsedFontSize !== null && parsedFontSize > 0);
  const lineHeight =
    parsedLineHeight !== null && parsedLineHeight > 0
      ? parsedLineHeight
      : parsedFontSize !== null && parsedFontSize > 0
        ? parsedFontSize * 1.25
        : DEFAULT_LINE_HEIGHT;
  const parsedPaddingTop = parsePx(style.paddingTop);
  const parsedPaddingBottom = parsePx(style.paddingBottom);
  const paddingY =
    hasStyledFont && parsedPaddingTop !== null && parsedPaddingBottom !== null
      ? parsedPaddingTop + parsedPaddingBottom
      : DEFAULT_PADDING_Y;
  return { lineHeight, paddingY };
}

function createDraftId(): string {
  return globalThis.crypto.randomUUID();
}

function revokeObjectUrl(url: string | undefined): void {
  if (url && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(url);
    } catch {
      void 0;
    }
  }
}

interface QueuedUploadTask {
  readonly id: string;
  readonly file: File;
  readonly kind: "image" | "file";
  readonly gen: number;
  readonly uploadRpc: ProjectRpcClient | null;
  readonly uploadResources: NonNullable<ReturnType<typeof useResourceClient>>;
}

interface ComposerProps {
  streaming: boolean;
  loading?: boolean;
  sessionId: string;
  onSend: (message: string, attachments?: SendableAttachment[]) => boolean;
  onAbort: () => void;
}

export function Composer({ streaming, loading = false, sessionId, onSend, onAbort }: ComposerProps) {
  const { t } = useI18n();
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const resources = useResourceClient(projectId);
  const { readyEpoch } = usePreviewTicketStatus(projectId);
  void readyEpoch;
  const isTouchKeyboard = usePointer() === "coarse";
  const viewport = useViewport();
  const composerRef = useRef<HTMLDivElement>(null);
  const containerWidth = useElementWidth(composerRef);
  const isCompact = containerWidth > 0 && containerWidth < CHAT_NARROW_BREAKPOINT;
  const isCompactPlaceholder = isCompact || viewport === "narrow" || isTouchKeyboard;
  const draftKey = `spherse:draft:${sessionId}`;
  const [input, setInput] = useState(() => localStorage.getItem(draftKey) ?? "");
  const [manualExpanded, setManualExpanded] = useState(false);
  const [contentExceeds3Lines, setContentExceeds3Lines] = useState(false);
  const [drafts, setDrafts] = useState<DraftAttachment[]>([]);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const shouldFocusOnReadyRef = useRef(true);
  const textareaFocusedRef = useRef(false);
  const inputRef = useRef(input);
  const draftsRef = useRef<DraftAttachment[]>([]);
  const draftRpcMapRef = useRef<Map<string, ProjectRpcClient>>(new Map());
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const activeRef = useRef(true);
  const sessionGenRef = useRef(0);
  const dragDepthRef = useRef(0);
  const uploadQueueRef = useRef<QueuedUploadTask[]>([]);
  const activeUploadsRef = useRef(0);
  const tRef = useRef(t);

  useEffect(() => {
    inputRef.current = input;
    tRef.current = t;
  });

  const updateDrafts = (updater: (prev: DraftAttachment[]) => DraftAttachment[]) => {
    const next = updater(draftsRef.current);
    draftsRef.current = next;
    setDrafts(next);
  };

  const hasBusyAttachment = drafts.some((d) => d.status !== "ready");
  const readyAttachments: SendableAttachment[] = [];
  for (const d of drafts) {
    if (d.status !== "ready" || !d.path || !d.mimeType) continue;
    if (d.kind === "image") {
      readyAttachments.push({
        type: "image",
        path: d.path,
        mimeType: d.mimeType,
        ...(d.width !== undefined ? { width: d.width } : {}),
        ...(d.height !== undefined ? { height: d.height } : {}),
      });
    } else {
      readyAttachments.push({
        type: "file",
        path: d.path,
        mimeType: d.mimeType,
        name: d.name,
        ...(d.size !== undefined ? { size: d.size } : {}),
      });
    }
  }
  const canSubmit =
    !streaming &&
    !loading &&
    !hasBusyAttachment &&
    (input.trim().length > 0 || readyAttachments.length > 0);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const { lineHeight, paddingY } = readTextareaMetrics(textarea);
    const minHeight = (isCompact ? 1 : 2) * lineHeight + paddingY;
    const midHeight = (isCompact ? 5 : 10) * lineHeight + paddingY;
    const maxHeight = (isCompact ? 12 : 20) * lineHeight + paddingY;
    const expandThreshold = (isCompact ? 3 : 2) * lineHeight + paddingY + 4;
    const prevScrollTop = textarea.scrollTop;
    textarea.style.height = "auto";
    const natural = textarea.scrollHeight;
    const exceeds = natural > expandThreshold;
    setContentExceeds3Lines(exceeds);
    if (!exceeds && manualExpanded) {
      setManualExpanded(false);
      return;
    }
    if (manualExpanded) {
      textarea.style.height = `${maxHeight}px`;
      textarea.style.overflowY = natural > maxHeight ? "auto" : "hidden";
    } else {
      const targetHeight = Math.max(minHeight, Math.min(natural, midHeight));
      textarea.style.height = `${targetHeight}px`;
      textarea.style.overflowY = natural > midHeight ? "auto" : "hidden";
    }
    textarea.scrollTop = prevScrollTop;
  }, [input, manualExpanded, isCompact, containerWidth, isTouchKeyboard, viewport]);

  useEffect(() => {
    if (input) {
      const timer = setTimeout(() => localStorage.setItem(draftKey, input), 300);
      return () => clearTimeout(timer);
    }
    localStorage.removeItem(draftKey);
  }, [input, draftKey]);

  useEffect(() => {
    activeRef.current = true;
    const deletedIds = deletedIdsRef.current;
    return () => {
      activeRef.current = false;
      sessionGenRef.current += 1;
      uploadQueueRef.current = [];
      if (inputRef.current) {
        localStorage.setItem(`spherse:draft:${sessionId}`, inputRef.current);
      }
      const pending = draftsRef.current;
      draftsRef.current = [];
      const rpcMap = draftRpcMapRef.current;
      draftRpcMapRef.current = new Map();
      deletedIds.clear();
      for (const item of pending) {
        revokeObjectUrl(item.localPreviewUrl);
        if (item.path) {
          const itemRpc = rpcMap.get(item.id);
          if (itemRpc) {
            void itemRpc.call("attachments.delete", { path: item.path }).catch(() => {});
          }
        }
      }
    };
  }, [sessionId]);

  const prevSessionIdRef = useRef(sessionId);
  useEffect(() => {
    if (prevSessionIdRef.current === sessionId) return;
    prevSessionIdRef.current = sessionId;
    setDrafts([]);
    setIsDraggingFiles(false);
    dragDepthRef.current = 0;
  }, [sessionId]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (document.activeElement !== textarea && isEditableElement(document.activeElement)) return;
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, []);

  useEffect(() => {
    if (loading) {
      if (textareaFocusedRef.current) {
        shouldFocusOnReadyRef.current = true;
      }
      return;
    }
    if (isTouchKeyboard || !shouldFocusOnReadyRef.current) return;
    shouldFocusOnReadyRef.current = false;
    if (document.activeElement !== textareaRef.current && isEditableElement(document.activeElement)) {
      return;
    }
    textareaRef.current?.focus();
  }, [loading, isTouchKeyboard]);

  function pumpUploadQueue() {
    while (
      activeUploadsRef.current < MAX_CONCURRENT_UPLOADS &&
      uploadQueueRef.current.length > 0
    ) {
      const task = uploadQueueRef.current.shift()!;
      if (
        !activeRef.current ||
        sessionGenRef.current !== task.gen ||
        deletedIdsRef.current.has(task.id)
      ) {
        continue;
      }
      activeUploadsRef.current += 1;
      void (async () => {
        try {
          if (task.kind === "image") {
            const { blob, width, height, mimeType: compressedMime } = await compressImage(task.file);
            if (
              !activeRef.current ||
              sessionGenRef.current !== task.gen ||
              deletedIdsRef.current.has(task.id)
            ) {
              return;
            }
            updateDrafts((prev) =>
              prev.map((d) => (d.id === task.id ? { ...d, status: "uploading" } : d)),
            );
            const res = await task.uploadResources.uploadAttachment(blob, {
              kind: "image",
              width,
              height,
            });
            if (
              !activeRef.current ||
              sessionGenRef.current !== task.gen ||
              deletedIdsRef.current.has(task.id)
            ) {
              void task.uploadRpc?.call("attachments.delete", { path: res.path }).catch(() => {});
              return;
            }
            if (task.uploadRpc) draftRpcMapRef.current.set(task.id, task.uploadRpc);
            updateDrafts((prev) =>
              prev.map((d) => {
                if (d.id !== task.id) return d;
                revokeObjectUrl(d.localPreviewUrl);
                return {
                  ...d,
                  status: "ready",
                  path: res.path,
                  mimeType: res.mimeType ?? compressedMime,
                  width,
                  height,
                  size: res.bytes,
                  localPreviewUrl: undefined,
                };
              }),
            );
          } else {
            const res = await task.uploadResources.uploadAttachment(task.file, {
              kind: "file",
              filename: task.file.name,
            });
            if (
              !activeRef.current ||
              sessionGenRef.current !== task.gen ||
              deletedIdsRef.current.has(task.id)
            ) {
              void task.uploadRpc?.call("attachments.delete", { path: res.path }).catch(() => {});
              return;
            }
            if (task.uploadRpc) draftRpcMapRef.current.set(task.id, task.uploadRpc);
            updateDrafts((prev) =>
              prev.map((d) =>
                d.id === task.id
                  ? {
                      ...d,
                      status: "ready",
                      path: res.path,
                      mimeType: res.mimeType,
                      name: res.name ?? d.name,
                      size: res.bytes,
                    }
                  : d,
              ),
            );
          }
        } catch (err) {
          if (
            !activeRef.current ||
            sessionGenRef.current !== task.gen ||
            deletedIdsRef.current.has(task.id)
          ) {
            return;
          }
          updateDrafts((prev) => {
            const target = prev.find((d) => d.id === task.id);
            revokeObjectUrl(target?.localPreviewUrl);
            return prev.filter((d) => d.id !== task.id);
          });
          draftRpcMapRef.current.delete(task.id);
          const msg = err instanceof Error ? err.message : String(err);
          if (task.kind === "image") {
            toast.error(tRef.current("chat.imageAttachFailed", { message: msg }));
          } else {
            toast.error(
              tRef.current("chat.fileAttachFailed", { name: task.file.name, message: msg }),
            );
          }
        } finally {
          activeUploadsRef.current -= 1;
          pumpUploadQueue();
        }
      })();
    }
  }

  const enqueueFiles = (incoming: readonly File[]) => {
      if (incoming.length === 0 || !resources) return;
      const available = MAX_ATTACHMENTS_PER_MESSAGE - draftsRef.current.length;
      if (available <= 0) {
        toast.error(t("chat.attachmentLimitReached", { max: MAX_ATTACHMENTS_PER_MESSAGE }));
        return;
      }
      let filesToAdd = incoming;
      if (incoming.length > available) {
        toast.error(t("chat.attachmentLimitReached", { max: MAX_ATTACHMENTS_PER_MESSAGE }));
        filesToAdd = incoming.slice(0, available);
      }

      const gen = sessionGenRef.current;
      const newDrafts: DraftAttachment[] = [];
      const newTasks: QueuedUploadTask[] = [];

      for (const file of filesToAdd) {
        const displayName = file.name || "file";
        if (file.size <= 0) {
          toast.error(t("chat.emptyFileNotAllowed", { name: displayName }));
          continue;
        }
        const isImage = isCompressibleImageFile(file);
        if (!isImage && file.size > MAX_FILE_ATTACHMENT_BYTES) {
          toast.error(
            t("chat.fileTooLarge", {
              name: displayName,
              limit: formatAttachmentBytes(MAX_FILE_ATTACHMENT_BYTES),
            }),
          );
          continue;
        }

        const id = createDraftId();
        let localPreviewUrl: string | undefined;
        if (isImage && typeof URL.createObjectURL === "function") {
          try {
            localPreviewUrl = URL.createObjectURL(file);
          } catch {
            localPreviewUrl = undefined;
          }
        }
        newDrafts.push({
          id,
          kind: isImage ? "image" : "file",
          name: displayName,
          size: file.size,
          status: isImage ? "compressing" : "uploading",
          ...(localPreviewUrl ? { localPreviewUrl } : {}),
        });
        newTasks.push({
          id,
          file,
          kind: isImage ? "image" : "file",
          gen,
          uploadRpc: rpc,
          uploadResources: resources,
        });
      }

      if (newDrafts.length === 0) return;
      updateDrafts((prev) => [...prev, ...newDrafts]);
      uploadQueueRef.current.push(...newTasks);
      pumpUploadQueue();
  };

  const send = () => {
    if (!canSubmit) return;
    const message = input.trim();
    const sent = onSend(
      message,
      readyAttachments.length > 0 ? readyAttachments : undefined,
    );
    if (!sent) return;
    for (const item of draftsRef.current) {
      revokeObjectUrl(item.localPreviewUrl);
    }
    draftsRef.current = [];
    draftRpcMapRef.current.clear();
    deletedIdsRef.current.clear();
    setInput("");
    setDrafts([]);
    localStorage.removeItem(draftKey);
    setManualExpanded(false);
  };

  const handleAttachClick = () => {
    if (loading || drafts.length >= MAX_ATTACHMENTS_PER_MESSAGE) return;
    fileInputRef.current?.click();
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (selected.length > 0) {
      enqueueFiles(selected);
    }
  };

  const handleRemoveDraft = (id: string) => {
    deletedIdsRef.current.add(id);
    uploadQueueRef.current = uploadQueueRef.current.filter((task) => task.id !== id);
    const target = draftsRef.current.find((d) => d.id === id);
    revokeObjectUrl(target?.localPreviewUrl);
    updateDrafts((prev) => prev.filter((d) => d.id !== id));
    const boundRpc = draftRpcMapRef.current.get(id) ?? rpc;
    draftRpcMapRef.current.delete(id);
    if (target?.path && boundRpc) {
      void boundRpc.call("attachments.delete", { path: target.path }).catch(() => {});
    }
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer) return;
    const hasFiles =
      event.dataTransfer.types?.includes("Files") || event.dataTransfer.files.length > 0;
    if (!hasFiles) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    const files = extractDroppedFiles(event.dataTransfer);
    if (files.length > 0) {
      enqueueFiles(files);
    }
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!event.clipboardData) return;
    const { files, shouldPreventDefault } = extractPastedFiles(event.clipboardData);
    if (files.length === 0) return;
    if (shouldPreventDefault) {
      event.preventDefault();
    }
    enqueueFiles(files);
  };

  const resolvePreviewUrl = (path: string) => resources?.getPreviewUrl(path) ?? "";

  return (
    <div
      ref={composerRef}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="border-t-0 bg-transparent ps-[calc(0.625rem+env(safe-area-inset-left))] pe-[calc(0.625rem+env(safe-area-inset-right))] pt-1.5 pb-[calc(0.75rem+env(safe-area-inset-bottom))] @[560px]/chat:border-t @[560px]/chat:border-border @[560px]/chat:bg-background @[560px]/chat:ps-[calc(1rem+env(safe-area-inset-left))] @[560px]/chat:pe-[calc(1rem+env(safe-area-inset-right))] @[560px]/chat:pt-3 @[560px]/chat:pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
      data-chat-composer
    >
      <div className="mx-auto w-full max-w-4xl">
        <AttachmentBar
          drafts={drafts}
          resolvePreviewUrl={resolvePreviewUrl}
          onRemove={handleRemoveDraft}
        />
        <div
          className={`relative flex items-end gap-0.5 rounded-2xl border bg-background px-1 pb-1 shadow-lg shadow-foreground/5 transition-colors focus-within:border-ring @[560px]/chat:block @[560px]/chat:rounded-lg @[560px]/chat:p-0 @[560px]/chat:shadow-none ${
            isDraggingFiles ? "border-ring ring-2 ring-ring/30" : "border-input"
          }`}
          data-chat-composer-input
        >
          {isDraggingFiles ? (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[inherit] bg-background/85 text-xs font-medium text-foreground backdrop-blur-xs">
              {t("chat.dropFilesHint")}
            </div>
          ) : null}
          <Textarea
            ref={textareaRef}
            className="min-h-0 w-full flex-1 min-w-0 resize-none border-none bg-transparent py-2 ps-3 pe-2 @[560px]/chat:pe-8 text-sm leading-5 shadow-none focus-visible:ring-0"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onPaste={handlePaste}
            onFocus={() => {
              textareaFocusedRef.current = true;
            }}
            onBlur={(event) => {
              if (!event.currentTarget.disabled) {
                textareaFocusedRef.current = false;
              }
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            placeholder={t(isCompactPlaceholder ? "chat.composerPlaceholderCompact" : "chat.composerPlaceholder")}
            enterKeyHint={isTouchKeyboard ? "enter" : "send"}
            onKeyDown={(event) => {
              if (
                !isTouchKeyboard &&
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                !composingRef.current
              ) {
                event.preventDefault();
                send();
              }
            }}
            disabled={loading}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleFileChange}
          />
          {contentExceeds3Lines && (
            <Button
              variant="ghost"
              size="icon-xs"
              className="absolute top-1.5 end-2.5"
              onClick={() => setManualExpanded((value) => !value)}
              title={manualExpanded ? t("chat.collapse") : t("chat.expand")}
              aria-label={manualExpanded ? t("chat.collapse") : t("chat.expand")}
            >
              {manualExpanded ? <ChevronsDownIcon /> : <ChevronsUpIcon />}
            </Button>
          )}
          <div className="flex shrink-0 items-center gap-0.5 pe-1 @[560px]/chat:justify-between @[560px]/chat:px-2 @[560px]/chat:pb-2 @[560px]/chat:pt-0.5">
            <Button
              variant="ghost"
              size="icon"
              disabled={loading || drafts.length >= MAX_ATTACHMENTS_PER_MESSAGE}
              onClick={handleAttachClick}
              title={t("chat.attachFiles")}
              aria-label={t("chat.attachFiles")}
            >
              <PaperclipIcon />
            </Button>
            {streaming ? (
              <Button
                variant="destructive"
                size="icon-lg"
                onClick={onAbort}
                title={t("chat.stop")}
                aria-label={t("chat.stop")}
              >
                <SquareIcon />
              </Button>
            ) : (
              <Button
                size="icon-lg"
                onClick={send}
                disabled={!canSubmit}
                title={t("chat.send")}
                aria-label={t("chat.send")}
              >
                <SendIcon />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

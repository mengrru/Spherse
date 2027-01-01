import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "@spherse/contracts";
import { useI18n } from "@spherse/i18n/react";
import { Button } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import {
  ChevronsDownIcon,
  ChevronsUpIcon,
  PaperclipIcon,
  SendIcon,
  SquareIcon,
} from "lucide-react";
import type { SendableAttachment } from "./types";
import { extractDroppedFiles, extractPastedFiles } from "./utils/attachments";
import { useAttachmentDrafts } from "./hooks/useAttachmentDrafts";
import { AttachmentBar } from "./AttachmentBar";
import { useProjectCtx } from "../../context/project-context";
import { useProjectRpc, useResourceClient } from "../../lib/use-connection";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";
import { usePointer } from "../../hooks/use-pointer";
import { useViewport } from "../../hooks/use-viewport";
import { useElementWidth } from "../../hooks/use-element-width";
import {
  getSessionDraftEpoch,
  isSessionDraftPurgedSince,
  sessionDraftStorageKey,
} from "../../lib/localstorage/chat-drafts";

const CHAT_NARROW_BREAKPOINT = 560;
const DEFAULT_LINE_HEIGHT = 20;
const DEFAULT_PADDING_Y = 16;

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
  const draftKey = sessionDraftStorageKey(sessionId);
  const [input, setInput] = useState(() => localStorage.getItem(draftKey) ?? "");
  const [manualExpanded, setManualExpanded] = useState(false);
  const [contentExceeds3Lines, setContentExceeds3Lines] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const shouldFocusOnReadyRef = useRef(true);
  const textareaFocusedRef = useRef(false);
  const inputRef = useRef(input);
  const draftEpochRef = useRef(getSessionDraftEpoch());
  const dragDepthRef = useRef(0);

  const {
    drafts,
    hasBusyAttachment,
    readyAttachments,
    enqueueFiles,
    removeDraft,
    commitSent,
  } = useAttachmentDrafts({ sessionId, rpc, resources });

  useEffect(() => {
    inputRef.current = input;
  });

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
    const mountEpoch = draftEpochRef.current;
    if (input) {
      const timer = setTimeout(() => {
        if (!isSessionDraftPurgedSince(sessionId, mountEpoch)) {
          localStorage.setItem(draftKey, input);
        }
      }, 300);
      return () => clearTimeout(timer);
    }
    localStorage.removeItem(draftKey);
  }, [input, draftKey, sessionId]);

  useEffect(() => {
    const mountEpoch = getSessionDraftEpoch();
    draftEpochRef.current = mountEpoch;
    return () => {
      if (inputRef.current && !isSessionDraftPurgedSince(sessionId, mountEpoch)) {
        localStorage.setItem(sessionDraftStorageKey(sessionId), inputRef.current);
      }
    };
  }, [sessionId]);

  const prevSessionIdRef = useRef(sessionId);
  useEffect(() => {
    if (prevSessionIdRef.current === sessionId) return;
    prevSessionIdRef.current = sessionId;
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

  const send = () => {
    if (!canSubmit) return;
    const message = input.trim();
    const sent = onSend(
      message,
      readyAttachments.length > 0 ? readyAttachments : undefined,
    );
    if (!sent) return;
    commitSent();
    setInput("");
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
    if (!loading && selected.length > 0) {
      enqueueFiles(selected);
    }
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (loading || !event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (loading || !event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (loading || !event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (loading || !event.dataTransfer) return;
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
    if (loading || !event.clipboardData) return;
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
          onRemove={removeDraft}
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

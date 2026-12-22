import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@spherse/i18n/react";
import { toast } from "sonner";
import { Button } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import { ChevronsDownIcon, ChevronsUpIcon, ImageIcon, Loader2Icon, SendIcon, SquareIcon } from "lucide-react";
import type { AttachedImage } from "./types";
import { compressImage } from "./utils/compress-image";
import { AttachmentBar, type AttachStatus } from "./AttachmentBar";
import { useProjectCtx } from "../../context/project-context";
import { useProjectRpc, useResourceClient } from "../../lib/use-connection";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";
import { usePointer } from "../../hooks/use-pointer";
import { useViewport } from "../../hooks/use-viewport";
import { useElementWidth } from "../../hooks/use-element-width";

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
  onSend: (message: string, image?: AttachedImage) => boolean;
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
  const [image, setImage] = useState<AttachedImage | null>(null);
  const [attachStatus, setAttachStatus] = useState<AttachStatus>("idle");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const shouldFocusOnReadyRef = useRef(true);
  const textareaFocusedRef = useRef(false);
  const inputRef = useRef(input);
  const imageRef = useRef<AttachedImage | null>(null);
  const rpcRef = useRef(rpc);
  const resourcesRef = useRef(resources);
  const activeRef = useRef(true);
  const uploadGenRef = useRef(0);
  useEffect(() => {
    inputRef.current = input;
  });
  useEffect(() => {
    rpcRef.current = rpc;
    resourcesRef.current = resources;
  }, [rpc, resources]);

  const attachBusy = attachStatus === "compressing" || attachStatus === "uploading";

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
    return () => {
      activeRef.current = false;
      uploadGenRef.current += 1;
      if (inputRef.current) {
        localStorage.setItem(`spherse:draft:${sessionId}`, inputRef.current);
      }
      const pending = imageRef.current;
      imageRef.current = null;
      if (pending && rpcRef.current) {
        void rpcRef.current.call("attachments.delete", { path: pending.path }).catch(() => {});
      }
    };
  }, [sessionId]);

  const prevSessionIdRef = useRef(sessionId);
  useEffect(() => {
    if (prevSessionIdRef.current === sessionId) return;
    prevSessionIdRef.current = sessionId;
    setImage(null);
    setAttachStatus("idle");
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
    const message = input.trim();
    if (!message || streaming || loading || attachBusy) return;
    const sent = onSend(message, image ?? undefined);
    if (!sent) return;
    imageRef.current = null;
    setInput("");
    setImage(null);
    setAttachStatus("idle");
    localStorage.removeItem(draftKey);
    setManualExpanded(false);
  };

  const handleAttachClick = () => {
    if (attachBusy) return;
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !resources) return;
    const gen = ++uploadGenRef.current;
    setAttachStatus("compressing");
    try {
      const { blob, width, height, mimeType: compressedMime } = await compressImage(file);
      if (!activeRef.current || uploadGenRef.current !== gen) return;
      setAttachStatus("uploading");
      const res = await resources.uploadAttachedImage(blob, { width, height });
      const activeRpc = rpcRef.current ?? rpc;
      const activeResources = resourcesRef.current ?? resources;
      if (!activeRef.current || uploadGenRef.current !== gen) {
        void activeRpc?.call("attachments.delete", { path: res.path }).catch(() => {});
        return;
      }
      const previous = imageRef.current;
      const nextImage: AttachedImage = {
        path: res.path,
        mimeType: res.mimeType ?? compressedMime,
        width,
        height,
        previewUrl: activeResources.getPreviewUrl(res.path),
      };
      imageRef.current = nextImage;
      setImage(nextImage);
      setAttachStatus("idle");
      if (previous && previous.path !== nextImage.path) {
        void activeRpc?.call("attachments.delete", { path: previous.path }).catch(() => {});
      }
    } catch (err) {
      if (!activeRef.current || uploadGenRef.current !== gen) return;
      setAttachStatus("error");
      toast.error(t("chat.imageAttachFailed", { message: (err as Error).message }));
    }
  };

  const handleRemoveImage = () => {
    uploadGenRef.current += 1;
    const path = imageRef.current?.path ?? image?.path;
    imageRef.current = null;
    setImage(null);
    setAttachStatus("idle");
    const activeRpc = rpcRef.current ?? rpc;
    if (path && activeRpc) {
      void activeRpc.call("attachments.delete", { path }).catch(() => {});
    }
  };

  return (
    <div
      ref={composerRef}
      className="border-t-0 bg-transparent ps-[calc(0.625rem+env(safe-area-inset-left))] pe-[calc(0.625rem+env(safe-area-inset-right))] pt-1.5 pb-[calc(0.75rem+env(safe-area-inset-bottom))] @[560px]/chat:border-t @[560px]/chat:border-border @[560px]/chat:bg-background @[560px]/chat:ps-[calc(1rem+env(safe-area-inset-left))] @[560px]/chat:pe-[calc(1rem+env(safe-area-inset-right))] @[560px]/chat:pt-3 @[560px]/chat:pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
      data-chat-composer
    >
      <div className="mx-auto w-full max-w-4xl">
        {(image || attachBusy) && (
          <AttachmentBar
            image={
              image
                ? { ...image, previewUrl: (resources?.getPreviewUrl(image.path) || image.previewUrl) }
                : null
            }
            status={attachStatus}
            onRemove={handleRemoveImage}
          />
        )}
        <div
          className="relative flex items-end gap-0.5 rounded-2xl border border-input bg-background px-1 pb-1 shadow-lg shadow-foreground/5 transition-colors focus-within:border-ring @[560px]/chat:block @[560px]/chat:rounded-lg @[560px]/chat:p-0 @[560px]/chat:shadow-none"
          data-chat-composer-input
        >
          <Textarea
            ref={textareaRef}
            className="min-h-0 w-full flex-1 min-w-0 resize-none border-none bg-transparent py-2 ps-3 pe-2 @[560px]/chat:pe-8 text-sm leading-5 shadow-none focus-visible:ring-0"
            value={input}
            onChange={(event) => setInput(event.target.value)}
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
            accept="image/*"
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
              disabled={attachBusy}
              onClick={handleAttachClick}
              title={t("chat.attachImage")}
              aria-label={t("chat.attachImage")}
            >
              {attachBusy ? <Loader2Icon className="animate-spin" /> : <ImageIcon />}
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
                disabled={!input.trim() || attachBusy}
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

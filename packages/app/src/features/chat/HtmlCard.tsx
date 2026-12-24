import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DownloadIcon, Maximize2Icon, XIcon, ChevronRightIcon, ChevronDownIcon } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import type { HtmlCard } from "./types";
import { Button } from "../../components/ui/button";
import { useProjectCtx } from "../../context/project-context";
import { useProjectRpc, useResourceClient } from "../../lib/use-connection";
import { useHostBridge } from "../../context/host-bridge-context";
import { useChatAgent } from "./chat-agent-context";
import { isPathInsideProject, toProjectRelative, joinProjectPath } from "../../lib/project-path";
import { mergeRefs } from "../../lib/utils";
import {
  buildFileSrcDoc,
  buildInlineSrcDoc,
  CROSS_ORIGIN_SANDBOX_IFRAME_SANDBOX,
  directoryOfPath,
  ensureCharset,
  isImageFile,
  OPAQUE_IFRAME_SANDBOX,
  type HtmlRuntimeContext,
} from "../../lib/html-sandbox";
import { useSandboxHtmlSource } from "../../components/sandbox-html-source";
import { useFadeReveal } from "../../hooks/use-fade-reveal";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";
import { useSdkIframeRef } from "../../ui-sdk/iframe-registry";

interface HtmlCardRendererProps {
  card: HtmlCard;
  defaultCollapsed?: boolean;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").trim() || "untitled";
}

export function HtmlCardRenderer({ card, defaultCollapsed = false }: HtmlCardRendererProps) {
  const { t } = useI18n();
  const { projectRoot, projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const resources = useResourceClient(projectId);
  const bridge = useHostBridge();
  const sandbox = bridge.previewSandbox;
  const agent = useChatAgent();
  const { ready: ticketReady, readyEpoch } = usePreviewTicketStatus(projectId);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const baseDir = useMemo(() => (card.file_path ? directoryOfPath(card.file_path) : ""), [card.file_path]);
  const [fetchedHtml, setFetchedHtml] = useState<string | null>(null);
  const [fetchSeq, setFetchSeq] = useState(0);
  const [fetchError, setFetchError] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const userTouched = useRef(false);

  const agentSessionId = agent?.sessionId;
  const agentId = agent?.agentId;
  const runtime: HtmlRuntimeContext | null = useMemo(
    () =>
      agentSessionId !== undefined && agentId !== undefined
        ? {
            sessionId: agentSessionId,
            agentId,
            projectId,
          }
        : null,
    [agentSessionId, agentId, projectId],
  );

  useEffect(() => {
    if (!userTouched.current) setCollapsed(defaultCollapsed);
  }, [defaultCollapsed]);

  const isImage = !!card.file_path && isImageFile(card.file_path);
  const effectiveHtml = card.html ?? fetchedHtml;
  const browserState = useSandboxHtmlSource({
    kind: "inline",
    sandbox,
    projectId,
    html: effectiveHtml,
    baseDir,
    runtime,
    enabled: !collapsed && !isImage,
  });
  const registeredOrigin = browserState.kind === "sandbox-url" ? browserState.origin : null;
  const sdkIframeRef = useSdkIframeRef(projectId, baseDir, {
    container: "chat-card",
    sandboxOrigin: registeredOrigin,
    runtime,
  });
  const mergedIframeRef = useMemo(() => mergeRefs(iframeRef, sdkIframeRef), [sdkIframeRef]);

  const previewUrl = useMemo(() => {
    void readyEpoch;
    if (!card.file_path || !resources || !ticketReady) return null;
    const url = resources.getPreviewUrl(card.file_path);
    return url || null;
  }, [card.file_path, resources, ticketReady, readyEpoch]);

  const previewBaseUrl = useMemo(() => {
    void readyEpoch;
    if (!resources || !ticketReady) return "";
    return resources.getPreviewUrl("");
  }, [resources, ticketReady, readyEpoch]);

  useEffect(() => {
    if (collapsed) return;
    if (card.html || isImage) return;
    if (sandbox) {
      if (!card.file_path) return;
      let cancelled = false;
      setFetchedHtml(null);
      setFetchError(false);
      sandbox
        .readPreviewResource(projectId, card.file_path)
        .then((res) => {
          if (cancelled) return;
          if (res.status !== 200) throw new Error(`status ${res.status}`);
          setFetchedHtml(new TextDecoder().decode(res.body));
          setFetchSeq((s) => s + 1);
        })
        .catch(() => {
          if (!cancelled) setFetchError(true);
        });
      return () => {
        cancelled = true;
      };
    }

    if (!previewUrl) return;
    let cancelled = false;
    setFetchedHtml(null);
    setFetchError(false);
    fetch(previewUrl)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`status ${res.status}`))))
      .then((html) => {
        if (!cancelled) {
          setFetchedHtml(html);
          setFetchSeq((s) => s + 1);
        }
      })
      .catch(() => {
        if (!cancelled) setFetchError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [collapsed, previewUrl, card.html, card.file_path, isImage, sandbox, projectId]);

  useEffect(() => {
    if (!expanded) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setExpanded(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const frameRevealKey = useMemo(() => {
    const prefix = `${projectId}:${expanded ? "fs" : "inline"}:${collapsed ? "1" : "0"}`;
    if (sandbox) {
      const detail =
        browserState.kind === "sandbox-url"
          ? browserState.url
          : browserState.kind === "opaque-srcdoc"
            ? String(browserState.seq)
            : browserState.kind;
      return `${prefix}:sandbox:${detail}`;
    }
    if (card.file_path && resources) {
      return `${prefix}:file:${card.file_path}:${readyEpoch}:${fetchError ? "err" : fetchSeq}`;
    }
    if (card.html) {
      return `${prefix}:inline:${readyEpoch}:${previewBaseUrl}:${card.html}`;
    }
    return `${prefix}:empty`;
  }, [
    projectId,
    expanded,
    collapsed,
    sandbox,
    browserState,
    card.file_path,
    card.html,
    resources,
    readyEpoch,
    fetchError,
    fetchSeq,
    previewBaseUrl,
  ]);
  const reveal = useFadeReveal(frameRevealKey);
  const { onLoad: revealOnLoad, onError: revealOnError } = reveal;

  const postRuntimeMessage = useCallback(
    (iframe: HTMLIFrameElement | null) => {
      if (!iframe || !runtime) return;
      const win = iframe.contentWindow;
      if (!win) return;
      const targetOrigin = browserState.kind === "sandbox-url" ? browserState.origin : "*";
      try {
        win.postMessage({ type: "spherse:runtime", ...runtime }, targetOrigin);
      } catch {
        return;
      }
    },
    [runtime, browserState],
  );

  const handleIframeLoad = useCallback(() => {
    revealOnLoad();
    postRuntimeMessage(iframeRef.current);
  }, [revealOnLoad, postRuntimeMessage]);

  const explicitWidth = card.width ?? card.max_width;
  const width = explicitWidth ? `${explicitWidth}px` : "100%";
  const height = Math.min(card.height ?? 400, card.max_height ?? 600);

  async function handleSave() {
    if (!card.html) return;

    const suggestedName = card.title
      ? sanitizeFileName(card.title) + ".html"
      : "untitled.html";

    if (!bridge.showSaveDialog) {
      try {
        const blob = new Blob([ensureCharset(card.html)], { type: "text/html" });
        await bridge.saveBlob?.(suggestedName, blob);
      } catch (err) {
        toast.error(t("chat.saveFailed", { message: (err as Error).message }));
      }
      return;
    }

    if (!rpc || !projectRoot) return;

    const defaultPath = joinProjectPath(projectRoot, suggestedName);

    const filePath = await bridge.showSaveDialog({
      defaultPath,
      filters: [{ name: "HTML", extensions: ["html", "htm"] }],
    });
    if (!filePath) return;

    if (!isPathInsideProject(projectRoot, filePath)) {
      toast.error(t("chat.fileMustBeInProject"));
      return;
    }

    const html = ensureCharset(card.html);

    const relativePath = toProjectRelative(projectRoot, filePath);
    try {
      await rpc.call("content.save", { path: relativePath, content: html });
      toast.success(t("chat.saveSuccess"));
    } catch (err) {
      toast.error(t("chat.saveFailed", { message: (err as Error).message }));
    }
  }

  const actionBtnClass =
    "text-muted-foreground opacity-100 transition-opacity hover:bg-transparent hover:text-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:group-focus-within/card:opacity-100 focus-visible:opacity-100 [.group-title_&]:opacity-100";

  const saveButton = card.html ? (
    <Button
      variant="ghost"
      size="icon-xs"
      onClick={handleSave}
      className={actionBtnClass}
      title={t("common.save")}
      aria-label={t("common.save")}
    >
      <DownloadIcon className="size-3.5" />
    </Button>
  ) : null;

  const collapseButton = defaultCollapsed ? (
    <Button
      variant="ghost"
      size="icon-xs"
      onClick={() => {
        userTouched.current = true;
        setCollapsed(true);
      }}
      className={actionBtnClass}
      title={t("chat.htmlCard.collapse")}
      aria-label={t("chat.htmlCard.collapse")}
    >
      <ChevronDownIcon className="size-3.5" />
    </Button>
  ) : null;

  const expandButton = (
    <Button
      variant="ghost"
      size="icon-xs"
      onClick={() => setExpanded(true)}
      className={actionBtnClass}
      title={t("chat.htmlCard.expand")}
      aria-label={t("chat.htmlCard.expand")}
    >
      <Maximize2Icon className="size-3.5" />
    </Button>
  );

  const headerActions = (
    <div className="flex items-center gap-1.5">
      {collapseButton}
      {saveButton}
      {expandButton}
    </div>
  );

  function renderIframe(h: string | number = height) {
    const cssHeight = typeof h === "number" ? `${h}px` : h;
    const iframeStyle = {
      width: "100%",
      height: cssHeight,
      border: "none",
      display: "block" as const,
    };
    const iframeCommonProps = {
      className: reveal.className,
      onLoad: handleIframeLoad,
      onError: revealOnError,
      onAnimationStart: reveal.onAnimationStart,
      onAnimationEnd: reveal.onAnimationEnd,
      style: iframeStyle,
    };

    if (isImage && previewUrl) {
      return (
        <img
          src={previewUrl}
          alt={card.title ?? ""}
          style={{
            display: "block",
            maxWidth: "100%",
            maxHeight: cssHeight,
            width: "auto",
            height: "auto",
            margin: "0 auto",
          }}
        />
      );
    }

    if (sandbox) {
      if (effectiveHtml !== null) {
        if (browserState.kind === "sandbox-url") {
          return (
            <iframe
              key="sandbox"
              ref={mergedIframeRef}
              src={browserState.url}
              sandbox={CROSS_ORIGIN_SANDBOX_IFRAME_SANDBOX}
              {...iframeCommonProps}
            />
          );
        }
        if (browserState.kind === "opaque-srcdoc") {
          return (
            <iframe
              key="opaque"
              ref={mergedIframeRef}
              srcDoc={browserState.srcDoc}
              sandbox={OPAQUE_IFRAME_SANDBOX}
              {...iframeCommonProps}
            />
          );
        }
      }
      if (fetchError || browserState.kind === "error") {
        return null;
      }
      return (
        <div
          className="flex items-center justify-center text-xs text-muted-foreground"
          style={{ height: iframeStyle.height }}
        >
          {t("chat.loading")}
        </div>
      );
    }

    if (card.file_path && resources) {
      if (!previewUrl) {
        return (
          <div
            className="flex items-center justify-center text-xs text-muted-foreground"
            style={{ height: iframeStyle.height }}
          >
            {t("chat.loading")}
          </div>
        );
      }
      if (effectiveHtml !== null) {
        return (
          <iframe
            ref={mergedIframeRef}
            srcDoc={buildFileSrcDoc(effectiveHtml, previewUrl, runtime)}
            sandbox={OPAQUE_IFRAME_SANDBOX}
            {...iframeCommonProps}
          />
        );
      }
      if (fetchError) {
        return (
          <iframe
            ref={mergedIframeRef}
            src={previewUrl}
            sandbox={OPAQUE_IFRAME_SANDBOX}
            {...iframeCommonProps}
          />
        );
      }
      return (
        <div
          className="flex items-center justify-center text-xs text-muted-foreground"
          style={{ height: iframeStyle.height }}
        >
          {t("chat.loading")}
        </div>
      );
    }

    if (card.html) {
      if (resources && !ticketReady) {
        return (
          <div
            className="flex items-center justify-center text-xs text-muted-foreground"
            style={{ height: iframeStyle.height }}
          >
            {t("chat.loading")}
          </div>
        );
      }
      return (
        <iframe
          ref={mergedIframeRef}
          srcDoc={buildInlineSrcDoc(card.html, previewBaseUrl, runtime)}
          sandbox={OPAQUE_IFRAME_SANDBOX}
          {...iframeCommonProps}
        />
      );
    }

    return null;
  }

  if (collapsed) {
    return (
      <div className="group/card my-2 overflow-hidden rounded-lg border border-border">
        <button
          type="button"
          onClick={() => {
            userTouched.current = true;
            setCollapsed(false);
          }}
          className="flex w-full items-center gap-2 bg-muted px-3 py-2 text-start transition-colors hover:bg-accent"
          title={t("chat.htmlCard.showCard")}
        >
          <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-xs text-muted-foreground">{card.file_path}</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className="group/card mx-auto my-2 overflow-hidden rounded-lg border border-border"
      style={{ maxWidth: "100%", width }}
    >
      {card.title ? (
        <div className="group-title flex items-center justify-between border-b border-border bg-muted px-3 py-1.5">
          <span className="truncate text-xs font-semibold text-muted-foreground">
            {card.title}
          </span>
          {headerActions}
        </div>
      ) : undefined}
      <div className="relative">
        {!card.title && (
          <div className="absolute end-1.5 top-1.5 z-10 rounded-md bg-background/80 p-0.5 backdrop-blur-sm">
            {headerActions}
          </div>
        )}
        {expanded ? (
          <div className="bg-muted/40" style={{ height: `${height}px` }} aria-hidden="true" />
        ) : (
          renderIframe()
        )}
      </div>
      {expanded &&
        createPortal(
          <div className="fixed inset-0 z-[100] flex flex-col bg-background">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2">
              <span className="truncate text-sm font-medium text-foreground">
                {card.title ?? ""}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setExpanded(false)}
                title={t("chat.close")}
                aria-label={t("chat.close")}
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
            <div className="min-h-0 flex-1 p-2">
              {renderIframe("100%")}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

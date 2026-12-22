import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useHostBridgeOrNull } from "../context/host-bridge-context";
import { useResourceClient } from "../lib/use-connection";
import {
  buildOpaqueFallbackSrcDoc,
  CROSS_ORIGIN_SANDBOX_IFRAME_SANDBOX,
  directoryOfPath,
  OPAQUE_IFRAME_SANDBOX,
} from "../lib/html-sandbox";
import { useFadeReveal } from "../hooks/use-fade-reveal";
import { cn } from "../lib/utils";
import { usePreviewTicketStatus } from "../stores/preview-ticket-store";
import { useSdkIframeRef, type SdkContainer } from "../ui-sdk/iframe-registry";

export interface SandboxedHtmlFrameProps {
  projectId: string;
  filePath: string;
  title: string;
  container?: SdkContainer;
  reloadKey?: number;
  className?: string;
  style?: CSSProperties;
  onError?: () => void;
  onLoad?: () => void;
}

type BrowserRenderState =
  | { kind: "loading" }
  | { kind: "sandbox-url"; url: string; origin: string }
  | { kind: "opaque-srcdoc"; srcDoc: string; seq: number }
  | { kind: "error" };

let opaqueSrcDocSeq = 0;

export function SandboxedHtmlFrame({
  projectId,
  filePath,
  title,
  container = "content-preview",
  reloadKey = 0,
  className,
  style,
  onError,
  onLoad,
}: SandboxedHtmlFrameProps) {
  const bridge = useHostBridgeOrNull();
  const sandbox = bridge?.previewSandbox;
  const resources = useResourceClient(projectId);
  const { ready: ticketReady, readyEpoch } = usePreviewTicketStatus(projectId);
  const baseDir = useMemo(() => directoryOfPath(filePath), [filePath]);
  const [browserState, setBrowserState] = useState<BrowserRenderState>({ kind: "loading" });
  const registeredOrigin = browserState.kind === "sandbox-url" ? browserState.origin : null;
  const iframeRef = useSdkIframeRef(projectId, baseDir, {
    container,
    sandboxOrigin: registeredOrigin,
  });
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    if (!sandbox) return;
    let cancelled = false;
    let ownedBlobUrls: string[] = [];
    setBrowserState({ kind: "loading" });

    void (async () => {
      const ready = await sandbox.ensureReady().catch(() => false);
      if (cancelled) return;
      const activeOrigin = ready ? sandbox.getActiveSandboxOrigin() : null;
      if (ready && activeOrigin) {
        const url = sandbox.getFileFrameUrl(projectId, filePath, reloadKey);
        if (url) {
          setBrowserState({ kind: "sandbox-url", url, origin: activeOrigin });
          return;
        }
      }
      try {
        const res = await sandbox.readPreviewResource(projectId, filePath);
        if (cancelled) return;
        if (res.status !== 200) {
          setBrowserState({ kind: "error" });
          onErrorRef.current?.();
          return;
        }
        const html = new TextDecoder().decode(res.body);
        const built = await buildOpaqueFallbackSrcDoc({
          html,
          projectId,
          baseDir,
          sandbox,
        });
        if (cancelled) {
          built.blobUrls.forEach((u) => URL.revokeObjectURL(u));
          return;
        }
        ownedBlobUrls = built.blobUrls;
        opaqueSrcDocSeq += 1;
        setBrowserState({ kind: "opaque-srcdoc", srcDoc: built.srcDoc, seq: opaqueSrcDocSeq });
      } catch {
        if (!cancelled) {
          setBrowserState({ kind: "error" });
          onErrorRef.current?.();
        }
      }
    })();

    return () => {
      cancelled = true;
      ownedBlobUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [sandbox, projectId, filePath, baseDir, reloadKey]);

  const directPreviewUrl = useMemo(() => {
    void readyEpoch;
    void reloadKey;
    if (sandbox || !ticketReady || !resources) return "";
    return resources.getPreviewUrl(filePath);
  }, [sandbox, ticketReady, readyEpoch, resources, filePath, reloadKey]);

  const frameKey = sandbox
    ? `${projectId}:${filePath}:${reloadKey}:${browserState.kind}:${
        browserState.kind === "sandbox-url"
          ? browserState.url
          : browserState.kind === "opaque-srcdoc"
            ? String(browserState.seq)
            : ""
      }`
    : `${projectId}:${filePath}:${reloadKey}:${readyEpoch}:${directPreviewUrl}`;
  const reveal = useFadeReveal(frameKey);
  const { onLoad: revealOnLoad, onError: revealOnError } = reveal;

  const handleLoad = useCallback(() => {
    revealOnLoad();
    onLoad?.();
  }, [revealOnLoad, onLoad]);

  const handleError = useCallback(() => {
    revealOnError();
    onError?.();
  }, [revealOnError, onError]);

  const mergedClassName = cn(className, reveal.className);

  if (sandbox) {
    if (browserState.kind === "sandbox-url") {
      return (
        <iframe
          key={`sandbox-${reloadKey}`}
          ref={iframeRef}
          src={browserState.url}
          className={mergedClassName}
          style={style}
          title={title}
          sandbox={CROSS_ORIGIN_SANDBOX_IFRAME_SANDBOX}
          onError={handleError}
          onLoad={handleLoad}
          onAnimationStart={reveal.onAnimationStart}
          onAnimationEnd={reveal.onAnimationEnd}
        />
      );
    }
    if (browserState.kind === "opaque-srcdoc") {
      return (
        <iframe
          key={`opaque-${reloadKey}`}
          ref={iframeRef}
          srcDoc={browserState.srcDoc}
          className={mergedClassName}
          style={style}
          title={title}
          sandbox={OPAQUE_IFRAME_SANDBOX}
          onError={handleError}
          onLoad={handleLoad}
          onAnimationStart={reveal.onAnimationStart}
          onAnimationEnd={reveal.onAnimationEnd}
        />
      );
    }
    return null;
  }

  if (!directPreviewUrl) return null;

  return (
    <iframe
      key={`${reloadKey}-${readyEpoch}`}
      ref={iframeRef}
      src={directPreviewUrl}
      className={mergedClassName}
      style={style}
      title={title}
      sandbox={OPAQUE_IFRAME_SANDBOX}
      onError={handleError}
      onLoad={handleLoad}
      onAnimationStart={reveal.onAnimationStart}
      onAnimationEnd={reveal.onAnimationEnd}
    />
  );
}

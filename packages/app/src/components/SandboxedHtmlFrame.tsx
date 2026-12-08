import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useHostBridgeOrNull } from "../context/host-bridge-context";
import { useApiClient } from "../lib/use-connection";
import {
  buildOpaqueFallbackSrcDoc,
  CROSS_ORIGIN_SANDBOX_IFRAME_SANDBOX,
  directoryOfPath,
  OPAQUE_IFRAME_SANDBOX,
} from "../lib/html-sandbox";
import { usePreviewTicketStatus } from "../stores/preview-ticket-store";
import { useSdkIframeRef } from "../ui-sdk/iframe-registry";

export interface SandboxedHtmlFrameProps {
  projectId: string;
  filePath: string;
  title: string;
  reloadKey?: number;
  className?: string;
  style?: CSSProperties;
  onError?: () => void;
  onLoad?: () => void;
}

type BrowserRenderState =
  | { kind: "loading" }
  | { kind: "sandbox-url"; url: string }
  | { kind: "opaque-srcdoc"; srcDoc: string }
  | { kind: "error" };

export function SandboxedHtmlFrame({
  projectId,
  filePath,
  title,
  reloadKey = 0,
  className,
  style,
  onError,
  onLoad,
}: SandboxedHtmlFrameProps) {
  const bridge = useHostBridgeOrNull();
  const sandbox = bridge?.previewSandbox;
  const client = useApiClient(projectId);
  const { ready: ticketReady, readyEpoch } = usePreviewTicketStatus(projectId);
  const baseDir = useMemo(() => directoryOfPath(filePath), [filePath]);
  const iframeRef = useSdkIframeRef(projectId, baseDir);
  const [browserState, setBrowserState] = useState<BrowserRenderState>({ kind: "loading" });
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
      if (ready) {
        const url = sandbox.getFileFrameUrl(projectId, filePath, reloadKey);
        if (url) {
          setBrowserState({ kind: "sandbox-url", url });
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
        setBrowserState({ kind: "opaque-srcdoc", srcDoc: built.srcDoc });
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
    if (sandbox || !ticketReady || !client) return "";
    return client.getPreviewUrl(filePath);
  }, [sandbox, ticketReady, readyEpoch, client, filePath, reloadKey]);

  if (sandbox) {
    if (browserState.kind === "sandbox-url") {
      return (
        <iframe
          key={reloadKey}
          ref={iframeRef}
          src={browserState.url}
          className={className}
          style={style}
          title={title}
          sandbox={CROSS_ORIGIN_SANDBOX_IFRAME_SANDBOX}
          onError={onError}
          onLoad={onLoad}
        />
      );
    }
    if (browserState.kind === "opaque-srcdoc") {
      return (
        <iframe
          key={reloadKey}
          ref={iframeRef}
          srcDoc={browserState.srcDoc}
          className={className}
          style={style}
          title={title}
          sandbox={OPAQUE_IFRAME_SANDBOX}
          onError={onError}
          onLoad={onLoad}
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
      className={className}
      style={style}
      title={title}
      sandbox={OPAQUE_IFRAME_SANDBOX}
      onError={onError}
      onLoad={onLoad}
    />
  );
}

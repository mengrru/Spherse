import { useEffect, useRef, useState } from "react";
import type { PreviewSandboxHostApi } from "../lib/host-bridge";
import {
  buildOpaqueFallbackSrcDoc,
  ensureCharset,
  ensureScrollable,
  ensureSdk,
  injectRuntimeScript,
  type HtmlRuntimeContext,
} from "../lib/html-sandbox";

export type BrowserHtmlRenderState =
  | { kind: "loading" }
  | { kind: "sandbox-url"; url: string; origin: string }
  | { kind: "opaque-srcdoc"; srcDoc: string; seq: number }
  | { kind: "error" };

export type SandboxHtmlSourceRequest =
  | {
      readonly kind: "file";
      readonly sandbox: PreviewSandboxHostApi | undefined;
      readonly projectId: string;
      readonly filePath: string;
      readonly baseDir: string;
      readonly reloadKey: number;
      readonly onError?: () => void;
    }
  | {
      readonly kind: "inline";
      readonly sandbox: PreviewSandboxHostApi | undefined;
      readonly projectId: string;
      readonly html: string | null;
      readonly baseDir: string;
      readonly runtime: HtmlRuntimeContext | null;
      readonly enabled: boolean;
    };

let opaqueSrcDocSeq = 0;

export function useSandboxHtmlSource(request: SandboxHtmlSourceRequest): BrowserHtmlRenderState {
  const [state, setState] = useState<BrowserHtmlRenderState>({ kind: "loading" });
  const onErrorRef = useRef(request.kind === "file" ? request.onError : undefined);

  useEffect(() => {
    onErrorRef.current = request.kind === "file" ? request.onError : undefined;
  });

  const { kind, sandbox, projectId, baseDir } = request;
  const filePath = kind === "file" ? request.filePath : "";
  const reloadKey = kind === "file" ? request.reloadKey : 0;
  const html = kind === "inline" ? request.html : null;
  const runtime = kind === "inline" ? request.runtime : null;
  const enabled = kind === "inline" ? request.enabled : true;

  useEffect(() => {
    if (!sandbox || !enabled || (kind === "inline" && html === null)) {
      setState((prev) => (prev.kind === "loading" ? prev : { kind: "loading" }));
      return;
    }

    let cancelled = false;
    let disposeCard: (() => void) | null = null;
    let ownedBlobUrls: string[] = [];
    setState({ kind: "loading" });

    void (async () => {
      const ready = await sandbox.ensureReady().catch(() => false);
      if (cancelled) return;
      const activeOrigin = ready ? sandbox.getActiveSandboxOrigin() : null;

      if (kind === "file") {
        if (ready && activeOrigin) {
          const url = sandbox.getFileFrameUrl(projectId, filePath, reloadKey);
          if (url) {
            setState({ kind: "sandbox-url", url, origin: activeOrigin });
            return;
          }
        }
        try {
          const res = await sandbox.readPreviewResource(projectId, filePath);
          if (cancelled) return;
          if (res.status !== 200) {
            setState({ kind: "error" });
            onErrorRef.current?.();
            return;
          }
          const decoded = new TextDecoder().decode(res.body);
          const built = await buildOpaqueFallbackSrcDoc({
            html: decoded,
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
          setState({ kind: "opaque-srcdoc", srcDoc: built.srcDoc, seq: opaqueSrcDocSeq });
        } catch {
          if (!cancelled) {
            setState({ kind: "error" });
            onErrorRef.current?.();
          }
        }
        return;
      }

      const inlineHtml = html as string;
      if (ready && activeOrigin) {
        const prepared = injectRuntimeScript(
          ensureSdk(ensureScrollable(ensureCharset(inlineHtml))),
          runtime,
        );
        const registered = sandbox.registerCard({
          projectId,
          html: prepared,
          baseDir,
        });
        if (registered) {
          disposeCard = registered.dispose;
          setState({ kind: "sandbox-url", url: registered.url, origin: activeOrigin });
          return;
        }
      }

      try {
        const built = await buildOpaqueFallbackSrcDoc({
          html: inlineHtml,
          projectId,
          baseDir,
          sandbox,
          runtime,
          scrollable: true,
        });
        if (cancelled) {
          built.blobUrls.forEach((u) => URL.revokeObjectURL(u));
          return;
        }
        ownedBlobUrls = built.blobUrls;
        opaqueSrcDocSeq += 1;
        setState({ kind: "opaque-srcdoc", srcDoc: built.srcDoc, seq: opaqueSrcDocSeq });
      } catch {
        if (!cancelled) {
          setState({ kind: "error" });
        }
      }
    })();

    return () => {
      cancelled = true;
      disposeCard?.();
      ownedBlobUrls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [kind, sandbox, projectId, baseDir, filePath, reloadKey, html, runtime, enabled]);

  return state;
}

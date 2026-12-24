import { useEffect, useRef } from "react";
import { useHostBridgeOrNull } from "../context/host-bridge-context";
import { getRegisteredSdkIframe, type SdkIframeEntry } from "./iframe-registry";

export function isAllowedSdkOrigin(
  eventOrigin: string,
  expectedSandboxOrigin: string | null,
): boolean {
  if (expectedSandboxOrigin) {
    return eventOrigin === expectedSandboxOrigin;
  }
  return eventOrigin === "null";
}

export interface VerifiedSdkMessage {
  readonly event: MessageEvent;
  readonly entry: SdkIframeEntry;
  readonly source: MessageEventSource;
  readonly expectedOrigin: string | null;
  readonly targetOrigin: string;
}

export interface SdkMessageRouterHandlers {
  onAction?: (msg: VerifiedSdkMessage) => void;
  onEventControl?: (msg: VerifiedSdkMessage) => void;
  onPreviewFetch?: (msg: VerifiedSdkMessage) => void;
}

export function useSdkMessageRouter(
  projectId: string,
  handlers: SdkMessageRouterHandlers,
): void {
  const bridge = useHostBridgeOrNull();
  const previewSandboxRef = useRef(bridge?.previewSandbox);
  const handlersRef = useRef(handlers);

  useEffect(() => {
    previewSandboxRef.current = bridge?.previewSandbox;
  }, [bridge?.previewSandbox]);

  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      const data = event.data as { type?: unknown } | null;
      const type = data?.type;
      if (
        type !== "spherse:action"
        && type !== "spherse:event-subscribe"
        && type !== "spherse:event-unsubscribe"
        && type !== "spherse:preview-fetch"
      ) {
        return;
      }
      if (!event.source) return;
      const entry = getRegisteredSdkIframe(event.source);
      if (!entry || entry.projectId !== projectId) return;
      const expectedOrigin =
        entry.sandboxOrigin !== undefined
          ? entry.sandboxOrigin
          : (previewSandboxRef.current?.getActiveSandboxOrigin() ?? null);
      if (!isAllowedSdkOrigin(event.origin, expectedOrigin)) return;

      const verified: VerifiedSdkMessage = {
        event,
        entry,
        source: event.source,
        expectedOrigin,
        targetOrigin: expectedOrigin ?? "*",
      };

      if (type === "spherse:action") {
        handlersRef.current.onAction?.(verified);
      } else if (type === "spherse:preview-fetch") {
        handlersRef.current.onPreviewFetch?.(verified);
      } else {
        handlersRef.current.onEventControl?.(verified);
      }
    };

    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, [projectId]);
}

import { useCallback, useEffect, useRef } from "react";

export interface SdkIframeEntry {
  projectId: string;
  baseDir?: string;
}

const registeredFrames = new WeakMap<MessageEventSource, SdkIframeEntry>();

export function registerSdkIframe(
  source: MessageEventSource,
  entry: SdkIframeEntry,
): void {
  registeredFrames.set(source, entry);
}

export function unregisterSdkIframe(source: MessageEventSource): void {
  registeredFrames.delete(source);
}

export function getRegisteredSdkIframe(
  source: MessageEventSource | null | undefined,
): SdkIframeEntry | undefined {
  if (!source) return undefined;
  return registeredFrames.get(source);
}

export function isRegisteredSdkIframe(
  source: MessageEventSource | null | undefined,
  projectId: string,
): boolean {
  const entry = getRegisteredSdkIframe(source);
  return entry !== undefined && entry.projectId === projectId;
}

export function useSdkIframeRef(
  projectId: string,
  baseDir?: string,
): (el: HTMLIFrameElement | null) => void {
  const winRef = useRef<Window | null>(null);

  useEffect(() => {
    if (winRef.current) {
      registerSdkIframe(winRef.current, { projectId, baseDir });
    }
  }, [projectId, baseDir]);

  useEffect(() => {
    return () => {
      if (winRef.current) {
        unregisterSdkIframe(winRef.current);
        winRef.current = null;
      }
    };
  }, []);

  return useCallback(
    (el: HTMLIFrameElement | null) => {
      if (winRef.current) {
        unregisterSdkIframe(winRef.current);
        winRef.current = null;
      }
      if (el?.contentWindow) {
        winRef.current = el.contentWindow;
        registerSdkIframe(el.contentWindow, { projectId, baseDir });
      }
    },
    [projectId, baseDir],
  );
}

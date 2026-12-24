import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { SdkContainer, SpherseRuntime } from "@spherse/sdk";

export type { SdkContainer };

export interface SdkIframeEntry {
  projectId: string;
  baseDir?: string;
  container?: SdkContainer;
  sandboxOrigin?: string | null;
  runtime?: SpherseRuntime | null;
}

type UnregisterListener = (source: MessageEventSource) => void;

const registeredFrames = new WeakMap<MessageEventSource, SdkIframeEntry>();
const unregisterListeners = new Set<UnregisterListener>();

export function onSdkIframeUnregister(listener: UnregisterListener): () => void {
  unregisterListeners.add(listener);
  return () => {
    unregisterListeners.delete(listener);
  };
}

export function registerSdkIframe(
  source: MessageEventSource,
  entry: SdkIframeEntry,
): void {
  registeredFrames.set(source, entry);
}

export function unregisterSdkIframe(source: MessageEventSource): void {
  if (!registeredFrames.delete(source)) return;
  for (const listener of unregisterListeners) {
    listener(source);
  }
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
  options?: {
    container?: SdkContainer;
    sandboxOrigin?: string | null;
    runtime?: SpherseRuntime | null;
  },
): (el: HTMLIFrameElement | null) => void {
  const winRef = useRef<Window | null>(null);
  const entryRef = useRef<SdkIframeEntry>({
    projectId,
    baseDir,
    container: options?.container,
    sandboxOrigin: options?.sandboxOrigin ?? null,
    runtime: options?.runtime ?? null,
  });

  useLayoutEffect(() => {
    const nextEntry: SdkIframeEntry = {
      projectId,
      baseDir,
      container: options?.container,
      sandboxOrigin: options?.sandboxOrigin ?? null,
      runtime: options?.runtime ?? null,
    };
    entryRef.current = nextEntry;
    if (winRef.current) {
      registerSdkIframe(winRef.current, nextEntry);
    }
  }, [projectId, baseDir, options?.container, options?.sandboxOrigin, options?.runtime]);

  useEffect(() => {
    return () => {
      if (winRef.current) {
        unregisterSdkIframe(winRef.current);
        winRef.current = null;
      }
    };
  }, []);

  return useCallback((el: HTMLIFrameElement | null) => {
    const nextWin = el?.contentWindow ?? null;
    if (winRef.current && winRef.current !== nextWin) {
      unregisterSdkIframe(winRef.current);
      winRef.current = null;
    }
    if (nextWin) {
      winRef.current = nextWin;
      registerSdkIframe(nextWin, entryRef.current);
    }
  }, []);
}

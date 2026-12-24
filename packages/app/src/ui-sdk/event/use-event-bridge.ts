import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { normalizeLocale } from "@spherse/i18n";
import {
  parseContract,
  schemas,
  type AgentUpdatedEvent,
  type SessionUpdatedEvent,
} from "@spherse/contracts";
import { useHostBridgeOrNull } from "../../context/host-bridge-context";
import { useBusSubscription } from "../../hooks/useBusSubscription";
import { useViewport } from "../../hooks/use-viewport";
import { useRuntimeCapabilities } from "../../queries/capabilities";
import { useAppStore } from "../../stores/app-store";
import { useSettingsStore } from "../../stores/settings-store";
import { buildHostBaseSnapshot, resolveColorScheme } from "../host-snapshot";
import { isRegisteredSdkIframe } from "../iframe-registry";
import { useSdkMessageRouter, type VerifiedSdkMessage } from "../use-sdk-message-router";
import { FileUpdateDebouncer, parseFileUpdate } from "./file-update";
import { deriveNavigateEvent } from "./navigate";
import { EventSubscriptionRegistry } from "./subscription-registry";
import type { EventControlMessage, EventSourceWindow } from "./types";

function isEventSourceWindow(source: MessageEventSource | null): source is WindowProxy {
  return !!source && "postMessage" in source;
}

function parseSessionUpdate(payload: unknown): SessionUpdatedEvent | null {
  try {
    return parseContract(schemas.sessionUpdatedPayload, payload);
  } catch {
    return null;
  }
}

function parseAgentUpdate(payload: unknown): AgentUpdatedEvent | null {
  try {
    return parseContract(schemas.agentUpdatedPayload, payload);
  } catch {
    return null;
  }
}

function useResolvedColorScheme(): "light" | "dark" {
  const themePref = useSettingsStore((s) => s.theme);
  const [scheme, setScheme] = useState<"light" | "dark">(() => resolveColorScheme(themePref));

  useEffect(() => {
    setScheme(resolveColorScheme(themePref));
    if (themePref !== "system" || typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setScheme(mq.matches ? "dark" : "light");
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [themePref]);

  return scheme;
}

export function useEventControlHandler(
  projectId: string,
): (msg: VerifiedSdkMessage) => void {
  const bridge = useHostBridgeOrNull();
  const registryRef = useRef(new EventSubscriptionRegistry());
  const debouncerRef = useRef(new FileUpdateDebouncer());
  const location = useLocation();
  const locale = useSettingsStore((s) => s.locale);
  const colorScheme = useResolvedColorScheme();
  const viewport = useViewport();
  const projectName = useAppStore((s) => s.projects.get(projectId)?.name ?? "");
  const runtimeCapabilities = useRuntimeCapabilities(projectId);

  useEffect(() => {
    const registry = registryRef.current;
    registry.setSourceValidator((source) =>
      isRegisteredSdkIframe(source as unknown as MessageEventSource, projectId),
    );
    return () => {
      registry.clear();
    };
  }, [projectId]);

  useBusSubscription(projectId, "fs-watch", (type, payload) => {
    if (type !== "change") return;
    const event = parseFileUpdate(payload);
    if (!event) return;
    debouncerRef.current.schedule(event, (nextEvent) => {
      registryRef.current.dispatchFileUpdate(nextEvent);
    });
  });

  useBusSubscription(projectId, "session", (type, payload) => {
    if (type !== "session_updated") return;
    const event = parseSessionUpdate(payload);
    if (event) registryRef.current.dispatchSessionUpdate(event);
  });

  useBusSubscription(projectId, "agent", (type, payload) => {
    if (type !== "agent_updated") return;
    const event = parseAgentUpdate(payload);
    if (event) registryRef.current.dispatchAgentUpdate(event);
  });

  useEffect(() => {
    registryRef.current.setNavigateCurrent(
      deriveNavigateEvent(location.pathname, location.search),
    );
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!bridge) {
      registryRef.current.setHostBase(null);
      return;
    }
    registryRef.current.setHostBase(
      buildHostBaseSnapshot(bridge, {
        projectId,
        projectName,
        locale: normalizeLocale(locale),
        colorScheme,
        viewport,
        runtimeCapabilities,
      }),
    );
  }, [bridge, projectId, projectName, locale, colorScheme, viewport, runtimeCapabilities]);

  useEffect(() => {
    const debouncer = debouncerRef.current;
    return () => debouncer.clear();
  }, []);

  return useCallback(({ event, entry, source, targetOrigin }: VerifiedSdkMessage) => {
    const data = event.data as EventControlMessage | null;
    if (
      !data
      || (data.type !== "spherse:event-subscribe" && data.type !== "spherse:event-unsubscribe")
      || typeof data.subscriptionId !== "string"
      || !isEventSourceWindow(source)
    ) {
      return;
    }

    const win = source as EventSourceWindow;
    if (data.type === "spherse:event-unsubscribe") {
      registryRef.current.unsubscribe(win, data.subscriptionId);
      return;
    }
    if (typeof data.event !== "string") return;
    registryRef.current.subscribe(
      win,
      data.subscriptionId,
      data.event,
      data.filter,
      targetOrigin,
      entry.container ?? "content-preview",
    );
  }, []);
}

export function useEventBridge(projectId: string): void {
  const onEventControl = useEventControlHandler(projectId);
  useSdkMessageRouter(projectId, { onEventControl });
}

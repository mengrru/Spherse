import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { normalizeLocale } from "@spherse/i18n";
import {
  parseContract,
  schemas,
  type AgentUpdatedEvent,
  type SessionUpdatedEvent,
} from "@spherse/contracts";
import type { ProjectRpcClient } from "../../lib/rpc/typed";
import { useHostBridgeOrNull } from "../../context/host-bridge-context";
import { useBusSubscription } from "../../hooks/useBusSubscription";
import { useViewport } from "../../hooks/use-viewport";
import { useRuntimeCapabilities } from "../../queries/capabilities";
import { useAppStore } from "../../stores/app-store";
import { useSettingsStore } from "../../stores/settings-store";
import { buildHostBaseSnapshot, resolveColorScheme } from "../host-snapshot";
import { getRegisteredSdkIframe, isRegisteredSdkIframe } from "../iframe-registry";
import { isAllowedSdkOrigin } from "../use-spherse-message-listener";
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

export function useEventBridge(
  projectId: string,
  rpc: ProjectRpcClient | null,
): void {
  const bridge = useHostBridgeOrNull();
  const previewSandboxRef = useRef(bridge?.previewSandbox);
  useEffect(() => {
    previewSandboxRef.current = bridge?.previewSandbox;
  }, [bridge?.previewSandbox]);
  const registryRef = useRef(new EventSubscriptionRegistry());
  const debouncerRef = useRef(new FileUpdateDebouncer());
  const location = useLocation();
  const locale = useSettingsStore((s) => s.locale);
  const colorScheme = useResolvedColorScheme();
  const viewport = useViewport();
  const projectName = useAppStore((s) => s.projects.get(projectId)?.name ?? "");
  const runtimeCapabilities = useRuntimeCapabilities(projectId);

  useEffect(() => {
    registryRef.current.setSourceValidator((source) =>
      isRegisteredSdkIframe(source as unknown as MessageEventSource, projectId),
    );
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
  }, [location.pathname, location.search, rpc]);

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
  }, [bridge, projectId, projectName, locale, colorScheme, viewport, runtimeCapabilities, rpc]);

  useEffect(() => {
    if (!rpc) return;
    const registry = registryRef.current;

    const handler = (message: MessageEvent) => {
      const data = message.data as EventControlMessage | null;
      if (
        !data
        || (data.type !== "spherse:event-subscribe"
          && data.type !== "spherse:event-unsubscribe")
        || typeof data.subscriptionId !== "string"
        || !isEventSourceWindow(message.source)
      ) {
        return;
      }
      const entry = getRegisteredSdkIframe(message.source);
      if (!entry || entry.projectId !== projectId) return;
      const expectedOrigin =
        entry.sandboxOrigin !== undefined
          ? entry.sandboxOrigin
          : (previewSandboxRef.current?.getActiveSandboxOrigin() ?? null);
      if (!isAllowedSdkOrigin(message.origin, expectedOrigin)) return;

      const source = message.source as EventSourceWindow;
      if (data.type === "spherse:event-unsubscribe") {
        registry.unsubscribe(source, data.subscriptionId);
        return;
      }
      if (typeof data.event !== "string") return;
      registry.subscribe(
        source,
        data.subscriptionId,
        data.event,
        data.filter,
        expectedOrigin ?? "*",
        entry.container ?? "content-preview",
      );
    };

    window.addEventListener("message", handler);
    return () => {
      window.removeEventListener("message", handler);
      registry.clear();
    };
  }, [rpc, projectId]);

  useEffect(() => {
    const debouncer = debouncerRef.current;
    return () => debouncer.clear();
  }, []);
}

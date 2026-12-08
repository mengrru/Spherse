import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import type { ApiClient } from "../../lib/api";
import { useHostBridgeOrNull } from "../../context/host-bridge-context";
import { useBusSubscription } from "../../hooks/useBusSubscription";
import { isRegisteredSdkIframe } from "../iframe-registry";
import { isAllowedSdkOrigin } from "../use-spherse-message-listener";
import { FileUpdateDebouncer, parseFileUpdate } from "./file-update";
import { deriveNavigateEvent } from "./navigate";
import { EventSubscriptionRegistry } from "./subscription-registry";
import type { EventControlMessage, EventSourceWindow } from "./types";

function isEventSourceWindow(source: MessageEventSource | null): source is WindowProxy {
  return !!source && "postMessage" in source;
}

export function useEventBridge(
  projectId: string,
  client: ApiClient | null,
): void {
  const bridge = useHostBridgeOrNull();
  const registryRef = useRef(new EventSubscriptionRegistry());
  const debouncerRef = useRef(new FileUpdateDebouncer());
  const location = useLocation();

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

  useEffect(() => {
    registryRef.current.setNavigateCurrent(
      deriveNavigateEvent(location.pathname, location.search),
    );
  }, [location.pathname, location.search, client]);

  useEffect(() => {
    if (!client) return;
    const registry = registryRef.current;

    const handler = (message: MessageEvent) => {
      const data = message.data as EventControlMessage | null;
      const sandboxOrigin = bridge?.previewSandbox?.getActiveSandboxOrigin() ?? null;
      if (
        !data
        || (data.type !== "spherse:event-subscribe"
          && data.type !== "spherse:event-unsubscribe")
        || typeof data.subscriptionId !== "string"
        || !isAllowedSdkOrigin(message.origin, sandboxOrigin)
        || !isRegisteredSdkIframe(message.source, projectId)
        || !isEventSourceWindow(message.source)
      ) {
        return;
      }

      const source = message.source as EventSourceWindow;
      if (data.type === "spherse:event-unsubscribe") {
        registry.unsubscribe(source, data.subscriptionId);
        return;
      }
      if (typeof data.event !== "string") return;
      registry.subscribe(source, data.subscriptionId, data.event, data.filter, sandboxOrigin ?? "*");
    };

    window.addEventListener("message", handler);
    return () => {
      window.removeEventListener("message", handler);
      registry.clear();
    };
  }, [client, projectId, bridge?.previewSandbox]);

  useEffect(() => {
    const debouncer = debouncerRef.current;
    return () => debouncer.clear();
  }, []);
}

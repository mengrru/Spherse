import { useEffect, useRef } from "react";
import { parseApiResponse, schemas } from "@spherse/contracts";
import { useProjectCtx } from "../context/project-context";
import { useConnection } from "../lib/use-connection";
import { useReconnectedSync } from "../hooks/useReconnectedSync";
import { requiresPreviewTicket, usePreviewTicketStore } from "../stores/preview-ticket-store";

const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;
const MIN_REFRESH_MS = 60_000;

export function PreviewTicketBridge() {
  const { projectId } = useProjectCtx();
  const { baseUrl, accessToken } = useConnection();
  const setTicket = usePreviewTicketStore((s) => s.setTicket);
  const clearProject = usePreviewTicketStore((s) => s.clearProject);
  const issueRef = useRef<((bumpEpoch: boolean) => void) | null>(null);

  useEffect(() => {
    if (!projectId || !requiresPreviewTicket(baseUrl, accessToken)) {
      issueRef.current = null;
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let activeController: AbortController | null = null;
    let retryDelay = INITIAL_RETRY_MS;

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const requestTicket = (bumpEpoch: boolean) => {
      if (cancelled) return;
      clearTimer();
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;

      void fetch(`${baseUrl}/api/projects/${encodeURIComponent(projectId)}/preview-ticket`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const raw: unknown = await res.json();
          return parseApiResponse(schemas.previewTicketResponse, raw);
        })
        .then((issued) => {
          if (cancelled || controller.signal.aborted) return;
          retryDelay = INITIAL_RETRY_MS;
          setTicket(
            projectId,
            { baseUrl, ticket: issued.ticket, expiresAt: issued.expiresAt },
            { bumpEpoch },
          );
          const ttlRemaining = Math.max(0, issued.expiresAt - Date.now());
          const nextRefreshMs = Math.max(MIN_REFRESH_MS, Math.floor(ttlRemaining * 0.5));
          timer = setTimeout(() => requestTicket(false), nextRefreshMs);
        })
        .catch(() => {
          if (cancelled || controller.signal.aborted) return;
          const delay = retryDelay;
          retryDelay = Math.min(MAX_RETRY_MS, retryDelay * 2);
          timer = setTimeout(() => requestTicket(bumpEpoch), delay);
        });
    };

    issueRef.current = requestTicket;
    requestTicket(false);

    return () => {
      cancelled = true;
      issueRef.current = null;
      clearTimer();
      activeController?.abort();
    };
  }, [projectId, baseUrl, accessToken, setTicket, clearProject]);

  useReconnectedSync(() => {
    issueRef.current?.(true);
  });

  return null;
}

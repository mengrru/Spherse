import { useEffect } from "react";
import { useBusSubscription } from "./useBusSubscription";
import { useReconnectedSync } from "./useReconnectedSync";
import { resolveResourcePath } from "../lib/rpc/shared.js";
import {
  getPreviewTicket,
  requiresPreviewTicket,
  usePreviewTicketStatus,
} from "../stores/preview-ticket-store";

const THEME_CSS_PATH = ".spherse/theme.css";

function buildThemeHref(baseUrl: string, projectId: string, accessToken: string | null): string | null {
  if (requiresPreviewTicket(baseUrl, accessToken)) {
    const ticket = getPreviewTicket(baseUrl, projectId);
    if (!ticket) return null;
    return `${resolveResourcePath(baseUrl, `/api/projects/${projectId}/preview/__ticket/${encodeURIComponent(ticket)}/.spherse/theme.css`)}?t=${Date.now()}`;
  }
  return `${resolveResourcePath(baseUrl, `/api/projects/${projectId}/preview/.spherse/theme.css`)}?t=${Date.now()}`;
}

function mountThemeLink(href: string): void {
  const existingLink = document.getElementById("custom-theme-link");
  if (existingLink) existingLink.remove();
  const link = document.createElement("link");
  link.id = "custom-theme-link";
  link.rel = "stylesheet";
  link.href = href;
  link.onerror = () => {
    link.remove();
  };
  document.head.appendChild(link);
}

export function useCustomTheme(
  projectRoot: string | undefined,
  baseUrl: string | undefined,
  projectId: string | undefined,
  accessToken: string | null = null,
) {
  const { readyEpoch } = usePreviewTicketStatus(projectId);

  useEffect(() => {
    const existingLink = document.getElementById("custom-theme-link");
    if (existingLink) existingLink.remove();

    if (!projectRoot || !baseUrl || !projectId) return;

    const href = buildThemeHref(baseUrl, projectId, accessToken);
    if (!href) return;
    mountThemeLink(href);
  }, [projectRoot, baseUrl, projectId, accessToken, readyEpoch]);

  useBusSubscription(projectId ?? "", "fs-watch", (_type, payload) => {
    if (!baseUrl || !projectId) return;
    const changedPath = (payload as { path?: string } | null)?.path?.replace(/\\/g, "/");
    if (changedPath !== THEME_CSS_PATH) return;
    const href = buildThemeHref(baseUrl, projectId, accessToken);
    if (href) mountThemeLink(href);
  });

  useReconnectedSync(() => {
    if (!baseUrl || !projectId) return;
    const href = buildThemeHref(baseUrl, projectId, accessToken);
    if (href) mountThemeLink(href);
  });
}

import { useEffect, useRef } from "react";
import { useBusSubscription } from "./useBusSubscription";
import { useReconnectedSync } from "./useReconnectedSync";
import { resolveResourcePath } from "../lib/rpc/shared.js";
import {
  getPreviewTicket,
  requiresPreviewTicket,
  usePreviewTicketStatus,
} from "../stores/preview-ticket-store";

const THEME_CSS_PATH = ".spherse/theme.css";
const THEME_LINK_ID = "custom-theme-link";
const STALE_ATTR = "data-custom-theme-stale";

let mountSeq = 0;
const loadedLinks = new WeakSet<HTMLLinkElement>();

function buildThemeHref(
  baseUrl: string,
  projectId: string,
  accessToken: string | null,
  seq: number,
): string | null {
  const token = `${Date.now()}-${seq}`;
  if (requiresPreviewTicket(baseUrl, accessToken)) {
    const ticket = getPreviewTicket(baseUrl, projectId);
    if (!ticket) return null;
    return `${resolveResourcePath(baseUrl, `/api/projects/${projectId}/preview/__ticket/${encodeURIComponent(ticket)}/.spherse/theme.css`)}?t=${token}`;
  }
  return `${resolveResourcePath(baseUrl, `/api/projects/${projectId}/preview/.spherse/theme.css`)}?t=${token}`;
}

function removeStaleThemeLinks(): void {
  for (const el of document.querySelectorAll<HTMLLinkElement>(`link[${STALE_ATTR}]`)) {
    el.onload = null;
    el.onerror = null;
    el.remove();
  }
}

function clearAllThemeLinks(): void {
  const existingLink = document.getElementById(THEME_LINK_ID) as HTMLLinkElement | null;
  if (existingLink) {
    existingLink.onload = null;
    existingLink.onerror = null;
    existingLink.remove();
  }
  removeStaleThemeLinks();
}

function mountThemeLink(href: string, preservePrevious: boolean): void {
  mountSeq += 1;
  const mySeq = mountSeq;
  const existingLink = document.getElementById(THEME_LINK_ID) as HTMLLinkElement | null;

  if (!preservePrevious) {
    clearAllThemeLinks();
  } else if (existingLink) {
    existingLink.onload = null;
    existingLink.onerror = null;
    if (loadedLinks.has(existingLink)) {
      existingLink.removeAttribute("id");
      existingLink.setAttribute(STALE_ATTR, "true");
    } else {
      existingLink.remove();
    }
  }

  const link = document.createElement("link");
  link.id = THEME_LINK_ID;
  link.rel = "stylesheet";
  link.href = href;
  link.onload = () => {
    loadedLinks.add(link);
    if (mySeq === mountSeq) {
      removeStaleThemeLinks();
    }
  };
  link.onerror = () => {
    link.remove();
    if (mySeq === mountSeq) {
      removeStaleThemeLinks();
    }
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
  const lastProjectIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    return () => {
      mountSeq += 1;
      clearAllThemeLinks();
    };
  }, []);

  useEffect(() => {
    if (!projectRoot || !baseUrl || !projectId) {
      lastProjectIdRef.current = undefined;
      mountSeq += 1;
      clearAllThemeLinks();
      return;
    }

    const sameProject = lastProjectIdRef.current === projectId;
    lastProjectIdRef.current = projectId;

    const href = buildThemeHref(baseUrl, projectId, accessToken, mountSeq + 1);
    if (!href) {
      if (!sameProject) {
        mountSeq += 1;
        clearAllThemeLinks();
      }
      return;
    }
    mountThemeLink(href, sameProject);
  }, [projectRoot, baseUrl, projectId, accessToken, readyEpoch]);

  useBusSubscription(projectId ?? "", "fs-watch", (_type, payload) => {
    if (!baseUrl || !projectId) return;
    const changedPath = (payload as { path?: string } | null)?.path?.replace(/\\/g, "/");
    if (changedPath !== THEME_CSS_PATH) return;
    const href = buildThemeHref(baseUrl, projectId, accessToken, mountSeq + 1);
    if (href) mountThemeLink(href, true);
  });

  useReconnectedSync(() => {
    if (!baseUrl || !projectId) return;
    const href = buildThemeHref(baseUrl, projectId, accessToken, mountSeq + 1);
    if (href) mountThemeLink(href, true);
  });
}

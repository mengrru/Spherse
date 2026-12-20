import type { OpenProjectHandle } from "@spherse/core";

export type QuickStartLocale = "zh-CN" | "zh-TW" | "en";

export const QUICKSTART_SIDE_PANEL_PATH = "quick-start/side-panel.html";
export const QUICKSTART_FLOATING_ASSISTANT_PATH = "quick-start/floating-assistant.html";
export const QUICKSTART_STATE_PATH = "quick-start/state.data.json";
export const QUICKSTART_FLOATING_ASSISTANT_DEFAULT_SIZE = {
  width: 280,
  height: 176,
} as const;
export const QUICKSTART_FLOATING_ASSISTANT_DEFAULT_POSITION = {
  anchor: "bottom-right",
  offsetX: 20,
  offsetY: 96,
} as const;

interface QuickStartLocaleCopy {
  sessionTitle: string;
  floatingPanelName: string;
}

const LOCALE_COPY: Record<QuickStartLocale, QuickStartLocaleCopy> = {
  "zh-CN": {
    sessionTitle: "快速开始",
    floatingPanelName: "小助手",
  },
  "zh-TW": {
    sessionTitle: "快速開始",
    floatingPanelName: "小助手",
  },
  en: {
    sessionTitle: "Quick Start",
    floatingPanelName: "Assistant",
  },
};

export function normalizeQuickStartLocale(locale?: string): QuickStartLocale {
  const val = String(locale ?? "").trim().toLowerCase();
  if (val.startsWith("en")) return "en";
  if (val === "zh-tw" || val === "zh-hk" || val === "zh-mo" || val.includes("hant")) {
    return "zh-TW";
  }
  return "zh-CN";
}

export function injectInitialLocale(html: string, locale: QuickStartLocale): string {
  return html.replace(
    /<html\b[^>]*>/i,
    `<html lang="${locale}" data-initial-locale="${locale}">`,
  );
}

export async function applyQuickStartTemplate(
  handle: OpenProjectHandle,
  locale?: string,
): Promise<void> {
  const normalizedLocale = normalizeQuickStartLocale(locale);
  const copy = LOCALE_COPY[normalizedLocale];

  const agents = handle.agents.list();
  const assistant =
    agents.find((agent) => agent.slug.startsWith("assistant-")) ??
    agents[0];
  if (!assistant) {
    throw new Error("Quick Start template requires a preset agent");
  }

  const [{ QUICKSTART_SIDE_PANEL_HTML, QUICKSTART_FLOATING_ASSISTANT_HTML }, sessionId] =
    await Promise.all([
      import("@spherse/presets/quickstart"),
      handle.sessions.createSession(assistant.id, "manual", copy.sessionTitle),
    ]);

  const sidePanelHtml = injectInitialLocale(QUICKSTART_SIDE_PANEL_HTML, normalizedLocale);
  const floatingAssistantHtml = injectInitialLocale(
    QUICKSTART_FLOATING_ASSISTANT_HTML,
    normalizedLocale,
  );
  const stateJson = `${JSON.stringify(
    {
      binding: {
        agentId: assistant.id,
        sessionId,
      },
    },
    null,
    2,
  )}\n`;

  await handle.project.writeFile(QUICKSTART_SIDE_PANEL_PATH, sidePanelHtml);
  await handle.project.writeFile(QUICKSTART_FLOATING_ASSISTANT_PATH, floatingAssistantHtml);
  await handle.project.writeFile(QUICKSTART_STATE_PATH, stateJson);
  await handle.project.updateSidePanelSettings(QUICKSTART_SIDE_PANEL_PATH);
  await handle.project.addFloatingPanel({
    path: QUICKSTART_FLOATING_ASSISTANT_PATH,
    name: copy.floatingPanelName,
    defaultSize: { ...QUICKSTART_FLOATING_ASSISTANT_DEFAULT_SIZE },
    defaultPosition: { ...QUICKSTART_FLOATING_ASSISTANT_DEFAULT_POSITION },
  });
}

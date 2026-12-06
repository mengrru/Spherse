import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HostBridgeProvider } from "../context/host-bridge-context";
import { createMockHostBridge } from "../test/host-bridge";
import { stubMatchMedia, type MatchMediaController } from "../test/match-media";
import {
  FEATURE_RULES,
  isFeatureEnabled,
  type FeatureEnv,
  type FeatureName,
} from "./feature-registry";
import { useFeature } from "./use-feature";

const WIDE_FINE_DESKTOP: FeatureEnv = { surface: "desktop", viewport: "wide", pointer: "fine" };
const WIDE_FINE_WEB: FeatureEnv = { surface: "web", viewport: "wide", pointer: "fine" };
const WIDE_FINE_BROWSER: FeatureEnv = { surface: "browser", viewport: "wide", pointer: "fine" };

const DESKTOP_ENABLED: readonly FeatureName[] = [
  "agent-dialog",
  "agent-mcp",
  "agent-mcp-stdio",
  "agent-memory",
  "agent-tool-run-command",
  "agent-trigger",
  "app-updater",
  "browser",
  "close-project",
  "content-split-pane",
  "debug-tools",
  "desktop-prefs",
  "file-download",
  "file-upload",
  "floating-browser",
  "floating-chat",
  "floating-content-browser",
  "mobile-access",
  "open-file-external",
  "open-project",
  "open-project-folder",
  "project-marketplace",
  "prompt-marketplace",
  "settings",
  "skill-local-install",
  "skill-marketplace",
  "text-selection-session",
];

const WEB_ENABLED: readonly FeatureName[] = [
  "agent-dialog",
  "agent-mcp",
  "agent-mcp-stdio",
  "agent-memory",
  "agent-tool-run-command",
  "agent-trigger",
  "content-split-pane",
  "file-download",
  "file-upload",
  "floating-chat",
  "floating-content-browser",
  "prompt-marketplace",
  "pwa-cache-update",
  "remote-connection",
  "settings",
  "skill-marketplace",
  "text-selection-session",
];

const BROWSER_ENABLED: readonly FeatureName[] = [
  "agent-dialog",
  "agent-mcp",
  "agent-memory",
  "agent-trigger",
  "content-split-pane",
  "floating-chat",
  "floating-content-browser",
  "open-project",
  "project-marketplace",
  "prompt-marketplace",
  "settings",
  "skill-marketplace",
  "text-selection-session",
];

describe("feature-registry", () => {
  const allFeatures = Object.keys(FEATURE_RULES) as FeatureName[];

  it("enables the exact expected feature set on wide fine desktop", () => {
    const actual = allFeatures.filter((f) => isFeatureEnabled(f, WIDE_FINE_DESKTOP)).sort();
    expect(actual).toEqual([...DESKTOP_ENABLED].sort());
  });

  it("enables the exact expected feature set on wide fine web", () => {
    const actual = allFeatures.filter((f) => isFeatureEnabled(f, WIDE_FINE_WEB)).sort();
    expect(actual).toEqual([...WEB_ENABLED].sort());
  });

  it("enables the exact expected feature set on wide fine browser", () => {
    const actual = allFeatures.filter((f) => isFeatureEnabled(f, WIDE_FINE_BROWSER)).sort();
    expect(actual).toEqual([...BROWSER_ENABLED].sort());
  });

  it("gates wide-only spatial features off on narrow viewports across all surfaces", () => {
    const wideOnly: FeatureName[] = [
      "floating-chat",
      "floating-content-browser",
      "content-split-pane",
      "floating-browser",
    ];
    for (const surface of ["desktop", "web", "browser"] as const) {
      for (const feature of wideOnly) {
        expect(isFeatureEnabled(feature, { surface, viewport: "narrow", pointer: "fine" })).toBe(false);
      }
    }
    expect(isFeatureEnabled("browser", { surface: "desktop", viewport: "narrow", pointer: "fine" })).toBe(true);
  });

  it("gates text-selection-session off on coarse pointers across all surfaces", () => {
    for (const surface of ["desktop", "web", "browser"] as const) {
      expect(
        isFeatureEnabled("text-selection-session", { surface, viewport: "wide", pointer: "fine" }),
      ).toBe(true);
      expect(
        isFeatureEnabled("text-selection-session", { surface, viewport: "wide", pointer: "coarse" }),
      ).toBe(false);
    }
  });

  it("gates cloud-auth to browser surface on local and dev channels only", () => {
    expect(isFeatureEnabled("cloud-auth", { ...WIDE_FINE_BROWSER, channel: "local" })).toBe(true);
    expect(isFeatureEnabled("cloud-auth", { ...WIDE_FINE_BROWSER, channel: "dev" })).toBe(true);
    expect(isFeatureEnabled("cloud-auth", { ...WIDE_FINE_BROWSER, channel: "prod" })).toBe(false);
    expect(isFeatureEnabled("cloud-auth", WIDE_FINE_BROWSER)).toBe(false);
    expect(isFeatureEnabled("cloud-auth", { ...WIDE_FINE_DESKTOP, channel: "local" })).toBe(false);
    expect(isFeatureEnabled("cloud-auth", { ...WIDE_FINE_WEB, channel: "dev" })).toBe(false);
  });

  it("evaluates reserved runtimeCapabilities only when provided", () => {
    expect(
      isFeatureEnabled("agent-memory", { ...WIDE_FINE_DESKTOP, runtimeCapabilities: null }),
    ).toBe(true);
    expect(
      isFeatureEnabled("agent-memory", { ...WIDE_FINE_DESKTOP, runtimeCapabilities: new Set() }),
    ).toBe(false);
    expect(
      isFeatureEnabled("agent-memory", {
        ...WIDE_FINE_DESKTOP,
        runtimeCapabilities: new Set(["agents.getMemoryConfig"]),
      }),
    ).toBe(true);
    expect(
      isFeatureEnabled("skill-marketplace", {
        ...WIDE_FINE_DESKTOP,
        runtimeCapabilities: new Set(["skills.listMarketplace"]),
      }),
    ).toBe(false);
    expect(
      isFeatureEnabled("skill-marketplace", {
        ...WIDE_FINE_DESKTOP,
        runtimeCapabilities: new Set(["skills.listMarketplace", "skills.installMarketplace"]),
      }),
    ).toBe(true);
  });
});

describe("useFeature on-demand subscription", () => {
  let media: MatchMediaController | null = null;

  afterEach(() => {
    media?.restore();
    media = null;
  });

  it("does not re-render surface-only consumers when viewport or pointer changes", () => {
    media = stubMatchMedia({ "(max-width: 767px)": false, "(pointer: coarse)": false });
    const bridge = createMockHostBridge({ surface: "desktop" });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(HostBridgeProvider, { bridge, children });

    let renders = 0;
    const { result } = renderHook(
      () => {
        renders += 1;
        return useFeature("settings");
      },
      { wrapper },
    );

    expect(result.current).toBe(true);
    expect(renders).toBe(1);
    expect(media.listenerCount()).toBe(0);

    act(() => {
      media!.setViewport("narrow");
      media!.setPointer("coarse");
    });

    expect(renders).toBe(1);
  });

  it("re-renders viewport-gated and pointer-gated consumers reactively", () => {
    media = stubMatchMedia({ "(max-width: 767px)": false, "(pointer: coarse)": false });
    const bridge = createMockHostBridge({ surface: "web" });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(HostBridgeProvider, { bridge, children });

    const splitHook = renderHook(() => useFeature("content-split-pane"), { wrapper });
    const selectionHook = renderHook(() => useFeature("text-selection-session"), { wrapper });

    expect(splitHook.result.current).toBe(true);
    expect(selectionHook.result.current).toBe(true);

    act(() => {
      media!.setViewport("narrow");
    });
    expect(splitHook.result.current).toBe(false);
    expect(selectionHook.result.current).toBe(true);

    act(() => {
      media!.setPointer("coarse");
    });
    expect(selectionHook.result.current).toBe(false);
  });
});

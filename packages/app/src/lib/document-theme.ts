import type { ThemeMode } from "./host-bridge";

const LIGHT_THEME_COLOR = "#fafafa";
const DARK_THEME_COLOR = "#171717";

export function normalizeThemeMode(value: unknown): ThemeMode {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

export function resolveColorScheme(themePref: ThemeMode): "light" | "dark" {
  if (themePref === "light" || themePref === "dark") return themePref;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

function syncThemeColorMeta(theme: ThemeMode): void {
  if (typeof document === "undefined") return;
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  for (const meta of metas) {
    if (theme === "light") {
      meta.content = LIGHT_THEME_COLOR;
    } else if (theme === "dark") {
      meta.content = DARK_THEME_COLOR;
    } else {
      const media = meta.getAttribute("media") ?? "";
      if (media.includes("dark")) {
        meta.content = DARK_THEME_COLOR;
      } else if (media.includes("light")) {
        meta.content = LIGHT_THEME_COLOR;
      }
    }
  }
}

export function applyDocumentTheme(theme: ThemeMode): void {
  if (typeof document === "undefined") return;
  const normalized = normalizeThemeMode(theme);
  const root = document.documentElement;
  if (normalized === "light" || normalized === "dark") {
    root.dataset.theme = normalized;
    root.style.colorScheme = normalized;
  } else {
    delete root.dataset.theme;
    root.style.colorScheme = "";
  }
  syncThemeColorMeta(normalized);
}

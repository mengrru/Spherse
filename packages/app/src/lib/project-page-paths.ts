import { normalizePolicySegment } from "./policy-path";

const WELCOME_PAGE_EXTENSIONS = new Set(["html", "htm", "png", "jpg", "jpeg", "gif", "webp", "svg"]);
const SIDE_PANEL_EXTENSIONS = new Set(["html", "htm"]);
const DRIVE_PREFIX_RE = /^[a-zA-Z]:/;

function normalizeProjectPagePath(input: string, extensions: ReadonlySet<string>): string | null {
  const trimmed = input.trim().replace(/\\/g, "/");
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    DRIVE_PREFIX_RE.test(trimmed) ||
    trimmed.includes("..")
  ) {
    return null;
  }
  const segments = trimmed.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0) return null;
  const normalized = segments.join("/");
  if (DRIVE_PREFIX_RE.test(normalized)) return null;
  if (normalizePolicySegment(segments[0]) === ".spherse") return null;
  const fileName = segments[segments.length - 1];
  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx <= 0) return null;
  const ext = fileName.slice(dotIdx + 1).toLowerCase();
  if (!extensions.has(ext)) return null;
  return normalized;
}

export function normalizeWelcomePagePath(input: string): string | null {
  return normalizeProjectPagePath(input, WELCOME_PAGE_EXTENSIONS);
}

export function normalizeSidePanelPath(input: string): string | null {
  return normalizeProjectPagePath(input, SIDE_PANEL_EXTENSIONS);
}

export function normalizeFloatingPanelPath(input: string): string | null {
  return normalizeProjectPagePath(input, SIDE_PANEL_EXTENSIONS);
}

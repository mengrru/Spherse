import { checkDownloadRateLimit } from "../rate-limit";
import { registerAction } from "../registry";
import { respond } from "../respond";

const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const MAX_FILENAME_LENGTH = 255;

// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME_RE = /[\x00-\x1f\x7f/\\:*?"<>|\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

const BLOCKED_DOWNLOAD_EXTENSIONS: ReadonlySet<string> = new Set([
  "exe",
  "bat",
  "cmd",
  "com",
  "msi",
  "scr",
  "ps1",
  "psm1",
  "vbs",
  "vbe",
  "js",
  "jse",
  "mjs",
  "cjs",
  "wsf",
  "wsh",
  "sh",
  "command",
  "hta",
  "lnk",
  "url",
  "webloc",
  "inetloc",
  "desktop",
  "jar",
  "jnlp",
  "reg",
  "pif",
  "cpl",
  "app",
  "dmg",
  "pkg",
  "apk",
  "dll",
  "so",
  "dylib",
  "iso",
  "img",
  "vhd",
  "vhdx",
  "appimage",
  "terminal",
  "mobileconfig",
  "workflow",
  "scpt",
]);

const SAFE_TEXT_MIMES: ReadonlySet<string> = new Set([
  "text/plain",
  "text/csv",
  "text/markdown",
  "text/tab-separated-values",
  "application/json",
  "application/xml",
  "text/xml",
  "text/yaml",
  "application/x-yaml",
  "application/octet-stream",
]);

function validateFilename(raw: unknown): { ok: true; filename: string } | { ok: false; error: "bad_request" | "unsupported_type" } {
  if (typeof raw !== "string") return { ok: false, error: "bad_request" };
  if (raw !== raw.trim()) return { ok: false, error: "bad_request" };
  const name = raw;
  if (!name || name.length > MAX_FILENAME_LENGTH || name === "." || name === "..") {
    return { ok: false, error: "bad_request" };
  }
  if (UNSAFE_FILENAME_RE.test(name)) return { ok: false, error: "bad_request" };
  if (name.endsWith(".") || name.endsWith(" ")) return { ok: false, error: "bad_request" };

  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (ext && BLOCKED_DOWNLOAD_EXTENSIONS.has(ext)) {
    return { ok: false, error: "unsupported_type" };
  }
  return { ok: true, filename: name };
}

function sanitizeMimeType(raw: unknown): string {
  if (typeof raw !== "string") return "application/octet-stream";
  const base = raw.split(";", 1)[0].trim().toLowerCase();
  if (SAFE_TEXT_MIMES.has(base)) return base;
  return "application/octet-stream";
}

async function fallbackSaveBlob(filename: string, blob: Blob): Promise<void> {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") {
    throw new Error("not_supported");
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

registerAction("downloadFile", async (params, ctx) => {
  const { data, filename, mimeType } = params as {
    data?: unknown;
    filename?: unknown;
    mimeType?: unknown;
  };
  const fail = (error: string) => respond(ctx, false, { error });

  if (!checkDownloadRateLimit(ctx.source)) return fail("rate_limited");

  const nameCheck = validateFilename(filename);
  if (!nameCheck.ok) return fail(nameCheck.error);

  let blob: Blob;
  if (data instanceof Blob) {
    if (data.size > MAX_DOWNLOAD_BYTES) return fail("file_too_large");
    const safeType =
      data.type && !data.type.toLowerCase().includes("html") && !data.type.toLowerCase().includes("svg")
        ? data.type
        : "application/octet-stream";
    blob = data.type === safeType ? data : new Blob([data], { type: safeType });
  } else if (typeof data === "string") {
    if (data.length > MAX_DOWNLOAD_BYTES) return fail("file_too_large");
    blob = new Blob([data], { type: sanitizeMimeType(mimeType) });
    if (blob.size > MAX_DOWNLOAD_BYTES) return fail("file_too_large");
  } else {
    return fail("bad_request");
  }

  try {
    if (ctx.saveBlob) {
      await ctx.saveBlob(nameCheck.filename, blob);
    } else {
      await fallbackSaveBlob(nameCheck.filename, blob);
    }
    respond(ctx, true);
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    fail(message === "not_supported" ? "not_supported" : "download_failed");
  }
});

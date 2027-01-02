export const MAX_SYNC_PATH_BYTES = 512;

const textEncoder = new TextEncoder();

const WINDOWS_RESERVED = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

const IGNORED_EXACT_SEGMENTS = new Set([
  "node_modules",
  ".git",
  "__macosx",
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
]);

const IGNORED_SUFFIXES = [
  ".spdata.tmp",
  ".spmem.tmp",
  ".spmeta.tmp",
  ".sptrim.tmp",
  ".spsync.tmp",
] as const;

const FORBIDDEN_SEGMENT_CHAR_RE = /[:*?"<>|]/;

function hasDisallowedControlOrBiDi(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (
      code <= 0x1f ||
      code === 0x7f ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

function isAllowedSphersePath(lowerSegments: readonly string[]): boolean {
  const n = lowerSegments.length;
  if (n < 2) return false;
  switch (lowerSegments[1]) {
    case "project.yaml":
    case "theme.css":
      return n === 2;
    case "skills":
    case "generated-images":
      return n >= 3;
    case "data":
      return n >= 4 && lowerSegments[2] === "cards";
    case "agents": {
      if (n < 4) return false;
      const slug = lowerSegments[2];
      if (!slug || slug.startsWith(".")) return false;
      switch (lowerSegments[3]) {
        case "profile.md":
        case "theme.css":
          return n === 4;
        case "skills":
        case "assets":
          return n >= 5;
        case "memory":
          return n === 5 && (lowerSegments[4] === "core.md" || lowerSegments[4] === "entries.jsonl");
        default:
          return false;
      }
    }
    default:
      return false;
  }
}

export function normalizeSyncRelPath(raw: string): string {
  return raw.replace(/\\/g, "/").normalize("NFC");
}

export function classifySyncPath(raw: string): "sync" | "exclude" {
  if (!raw || raw.startsWith("/") || raw.endsWith("/") || raw.includes("\\")) {
    return "exclude";
  }
  if (raw.normalize("NFC") !== raw) {
    return "exclude";
  }
  if (textEncoder.encode(raw).byteLength > MAX_SYNC_PATH_BYTES) {
    return "exclude";
  }
  if (hasDisallowedControlOrBiDi(raw)) {
    return "exclude";
  }

  const segments = raw.split("/");
  const lowerSegments: string[] = new Array(segments.length);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === "." || seg === "..") return "exclude";
    if (seg.endsWith(".") || seg.endsWith(" ")) return "exclude";
    if (FORBIDDEN_SEGMENT_CHAR_RE.test(seg)) return "exclude";
    const lower = seg.toLowerCase();
    const dot = lower.indexOf(".");
    const base = (dot >= 0 ? lower.slice(0, dot) : lower).replace(/ +$/, "");
    if (WINDOWS_RESERVED.has(base)) return "exclude";
    if (IGNORED_EXACT_SEGMENTS.has(lower)) return "exclude";
    if (lower.startsWith(".tmp-skill-") || lower.includes(".corrupt-")) return "exclude";
    for (const suffix of IGNORED_SUFFIXES) {
      if (lower.endsWith(suffix)) return "exclude";
    }
    lowerSegments[i] = lower;
  }

  if (lowerSegments[0] === ".spherse") {
    return isAllowedSphersePath(lowerSegments) ? "sync" : "exclude";
  }
  return "sync";
}

export function shouldTraverseSyncDir(relDir: string): boolean {
  if (!relDir) return true;
  if (relDir.normalize("NFC") !== relDir) return false;
  const segments = relDir.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return false;
    const lower = seg.toLowerCase();
    if (IGNORED_EXACT_SEGMENTS.has(lower)) return false;
    if (lower.startsWith(".tmp-skill-")) return false;
  }
  const lower0 = segments[0].toLowerCase();
  if (lower0 !== ".spherse") return true;
  if (segments.length === 1) return true;
  const lower1 = segments[1].toLowerCase();
  if (lower1 === "skills" || lower1 === "generated-images") return true;
  if (lower1 === "data") {
    return segments.length === 2 || segments[2].toLowerCase() === "cards";
  }
  if (lower1 === "agents") {
    if (segments.length === 2) return true;
    const slug = segments[2];
    if (!slug || slug.startsWith(".")) return false;
    if (segments.length === 3) return true;
    const sub = segments[3].toLowerCase();
    return sub === "skills" || sub === "assets" || sub === "memory";
  }
  return false;
}

function formatUtcTimestamp(nowMs: number): string {
  const d = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

function shortDeviceTag(deviceId: string): string {
  const cleaned = deviceId.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  return (cleaned.slice(0, 4) || "dev0").padEnd(4, "0");
}

function splitConflictFilename(filename: string): { stem: string; ext: string } {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".data.json") && filename.length > ".data.json".length) {
    return {
      stem: filename.slice(0, -".data.json".length),
      ext: filename.slice(-".data.json".length),
    };
  }
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) {
    return { stem: filename, ext: "" };
  }
  return { stem: filename.slice(0, dot), ext: filename.slice(dot) };
}

function truncateUtf8(str: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  let out = "";
  let bytes = 0;
  for (const ch of str) {
    const chBytes = textEncoder.encode(ch).byteLength;
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out.replace(/[. ]+$/, "") || "file";
}

export function buildConflictPath(
  relPath: string,
  nowMs: number,
  deviceId: string,
  existingLowerPaths: ReadonlySet<string>,
): string {
  const ts = formatUtcTimestamp(nowMs);
  const dev = shortDeviceTag(deviceId);

  const isSpherseMeta = relPath.toLowerCase().startsWith(".spherse/");
  let dir: string;
  let filename: string;
  if (isSpherseMeta) {
    const inner = relPath.slice(".spherse/".length);
    const slash = inner.lastIndexOf("/");
    const innerDir = slash >= 0 ? inner.slice(0, slash) : "";
    filename = slash >= 0 ? inner.slice(slash + 1) : inner;
    dir = innerDir ? `_sync-conflicts/${ts}-${dev}/${innerDir}` : `_sync-conflicts/${ts}-${dev}`;
  } else {
    const slash = relPath.lastIndexOf("/");
    dir = slash >= 0 ? relPath.slice(0, slash) : "";
    filename = slash >= 0 ? relPath.slice(slash + 1) : relPath;
  }

  const { stem, ext } = splitConflictFilename(filename);
  const candidateFor = (index: number): string => {
    const suffix = isSpherseMeta
      ? index === 1
        ? ext
        : `-${index}${ext}`
      : index === 1
        ? `.conflict-${ts}-${dev}${ext}`
        : `.conflict-${ts}-${dev}-${index}${ext}`;
    const prefix = dir ? `${dir}/` : "";
    const fixedBytes = textEncoder.encode(prefix).byteLength + textEncoder.encode(suffix).byteLength;
    const budget = MAX_SYNC_PATH_BYTES - fixedBytes;
    const safeStem =
      textEncoder.encode(stem).byteLength <= budget
        ? stem
        : truncateUtf8(stem, Math.max(1, budget));
    const candidate = `${prefix}${safeStem}${suffix}`;
    if (textEncoder.encode(candidate).byteLength <= MAX_SYNC_PATH_BYTES) {
      return candidate;
    }
    const fallbackStem = truncateUtf8(stem, 32);
    return `_sync-conflicts/${ts}-${dev}/${fallbackStem}${index === 1 ? "" : `-${index}`}${ext}`;
  };

  for (let i = 1; i < 1000; i += 1) {
    const candidate = candidateFor(i);
    if (!existingLowerPaths.has(candidate.toLowerCase()) && classifySyncPath(candidate) === "sync") {
      return candidate;
    }
  }
  return candidateFor(Date.now());
}

export function sanitizeCloudSpaceName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const nfc = raw.normalize("NFC");
  let cleaned = "";
  for (const ch of nfc) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code <= 0x1f ||
      code === 0x7f ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      cleaned += " ";
    } else {
      cleaned += ch;
    }
  }
  const trimmed = cleaned.trim();
  if (!trimmed) return undefined;
  const truncated = Array.from(trimmed).slice(0, 64).join("").trim();
  return truncated || undefined;
}

export function extractAgentSlugFromMemoryPath(relPath: string): string | null {
  const match = /^\.spherse\/agents\/([^/]+)\/memory\/(?:core\.md|entries\.jsonl)$/i.exec(relPath);
  return match ? match[1] : null;
}

export function isAgentProfilePath(relPath: string): boolean {
  return /^\.spherse\/agents\/[^/]+\/profile\.md$/i.test(relPath);
}

export function isProjectConfigPath(relPath: string): boolean {
  return relPath.toLowerCase() === ".spherse/project.yaml";
}

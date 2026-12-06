export const STREAM_FADE_CLASS =
  "animate-[sp-stream-fade_350ms_ease-out_both] motion-reduce:animate-none";

export interface StreamFadeOptions {
  skipBeforeOffset: number;
  cutOffsets: readonly number[];
  sourceText?: string;
}

export interface TextSegment {
  text: string;
  offset: number;
}

interface HastPositionPoint {
  offset?: number;
}

interface HastPosition {
  start?: HastPositionPoint;
}

interface HastText {
  type: "text";
  value: string;
  position?: HastPosition;
}

interface HastElement {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastChild[];
  position?: HastPosition;
}

interface HastRoot {
  type: "root";
  children: HastChild[];
}

type HastChild = HastElement | HastText | { type: string; children?: HastChild[] };

const PHRASING_CONTAINERS = new Set([
  "p",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "em",
  "del",
  "a",
  "code",
  "td",
  "th",
  "span",
]);

const HORIZONTAL_WHITESPACE = /^[ \t]+$/;
const WHITESPACE_ONLY = /^\s+$/;
const FENCE_OPEN_PREFIX = /^ *(?:`{3,}|~{3,})/;
const FALLBACK_TOKEN_RE = /[A-Za-z0-9_]+[ \t]*|[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]{1,2}[ \t]*|\n|[^\s\n]+[ \t]*|[ \t]+/g;

const wordSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "word" })
    : null;

export function segmentProse(text: string): TextSegment[] {
  if (!text) return [];
  const raw: TextSegment[] = [];

  if (wordSegmenter) {
    for (const part of wordSegmenter.segment(text)) {
      raw.push({ text: part.segment, offset: part.index });
    }
  } else {
    let match: RegExpExecArray | null;
    FALLBACK_TOKEN_RE.lastIndex = 0;
    while ((match = FALLBACK_TOKEN_RE.exec(text)) !== null) {
      raw.push({ text: match[0], offset: match.index });
    }
  }

  const merged: TextSegment[] = [];
  for (const seg of raw) {
    if (merged.length > 0 && HORIZONTAL_WHITESPACE.test(seg.text)) {
      const prev = merged[merged.length - 1];
      if (!prev.text.endsWith("\n")) {
        prev.text += seg.text;
        continue;
      }
    }
    merged.push({ text: seg.text, offset: seg.offset });
  }
  return merged;
}

export function segmentLines(text: string): TextSegment[] {
  if (!text) return [];
  const segments: TextSegment[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      segments.push({ text: text.slice(start, i + 1), offset: start });
      start = i + 1;
    }
  }
  if (start < text.length) {
    segments.push({ text: text.slice(start), offset: start });
  }
  return segments;
}

export function computeBatchDelay(offset: number, cutOffsets: readonly number[]): number {
  if (cutOffsets.length === 0) return 0;
  let lo = 0;
  let hi = cutOffsets.length - 1;
  let batchStart = cutOffsets[0];

  if (offset < batchStart) {
    batchStart = 0;
  } else {
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cutOffsets[mid] <= offset) {
        batchStart = cutOffsets[mid];
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
  }

  const charsInBatch = Math.max(0, offset - batchStart);
  return Math.min(Math.floor(charsInBatch / 6) * 20, 120);
}

function resolveCodeBodyStartOffset(
  parentStartOffset: number | undefined,
  sourceText: string | undefined,
): number | undefined {
  if (parentStartOffset === undefined) return undefined;
  if (sourceText === undefined) return parentStartOffset;
  const slice = sourceText.slice(parentStartOffset);
  if (FENCE_OPEN_PREFIX.test(slice)) {
    const newlineIndex = sourceText.indexOf("\n", parentStartOffset);
    if (newlineIndex >= 0) return newlineIndex + 1;
  }
  return parentStartOffset;
}

function isElement(node: HastChild): node is HastElement {
  return node.type === "element" && typeof (node as HastElement).tagName === "string";
}

function isText(node: HastChild): node is HastText {
  return node.type === "text" && typeof (node as HastText).value === "string";
}

function transformChildren(
  children: HastChild[],
  parentTag: string | null,
  grandParentTag: string | null,
  parentStartOffset: number | undefined,
  options: StreamFadeOptions,
): HastChild[] {
  const canWrapText = parentTag !== null && PHRASING_CONTAINERS.has(parentTag);
  const inPreCode = parentTag === "code" && grandParentTag === "pre";
  const next: HastChild[] = [];

  for (const child of children) {
    if (isElement(child)) {
      if (child.children && child.children.length > 0) {
        const childStartOffset = child.position?.start?.offset ?? parentStartOffset;
        child.children = transformChildren(
          child.children,
          child.tagName,
          parentTag,
          childStartOffset,
          options,
        );
      }
      next.push(child);
      continue;
    }

    if (canWrapText && isText(child) && child.value.length > 0) {
      if (!inPreCode && child.position === undefined && WHITESPACE_ONLY.test(child.value)) {
        next.push(child);
        continue;
      }

      const baseOffset =
        child.position?.start?.offset ??
        (inPreCode ? resolveCodeBodyStartOffset(parentStartOffset, options.sourceText) : undefined);
      const segments = inPreCode ? segmentLines(child.value) : segmentProse(child.value);

      for (const seg of segments) {
        const segOffset = baseOffset !== undefined ? baseOffset + seg.offset : undefined;
        if (segOffset !== undefined && segOffset < options.skipBeforeOffset) {
          const prev = next[next.length - 1];
          if (prev && isText(prev)) {
            prev.value += seg.text;
          } else {
            next.push({ type: "text", value: seg.text });
          }
          continue;
        }

        const delay =
          segOffset !== undefined ? computeBatchDelay(segOffset, options.cutOffsets) : 0;
        next.push({
          type: "element",
          tagName: "span",
          properties: {
            className: [STREAM_FADE_CLASS],
            ...(delay > 0 ? { style: `animation-delay:${delay}ms` } : {}),
          },
          children: [{ type: "text", value: seg.text }],
        });
      }
      continue;
    }

    next.push(child);
  }

  return next;
}

export function rehypeStreamFade(options: StreamFadeOptions) {
  return (tree: HastRoot) => {
    if (!tree.children || tree.children.length === 0) return;
    tree.children = transformChildren(tree.children, null, null, undefined, options);
  };
}

import { serverAccessPolicy, toProjectRelativePath } from "@spherse/core";
import {
  buildPreviewAssetHeaders,
  buildPreviewHtmlHeaders,
  buildPreviewNotModifiedHeaders,
  buildPreviewSdkHeaders,
  decodePreviewRelPath,
  formatPreviewEtag,
  hasEncodedPathSeparator,
  injectPreviewSdk,
  isPreviewHtmlExtension,
  isPreviewNotModified,
  isPreviewSdkRequest,
  parseByteRange,
  PREVIEW_CONTENT_TYPES,
  PREVIEW_MAX_HTML_BYTES,
  resolvePreviewExtension,
  type PreviewByteRange,
} from "@spherse/sdk/preview";
import { SDK_SOURCE } from "@spherse/sdk/source";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface OpfsPreviewResponse {
  status: number;
  contentType: string;
  body: ArrayBuffer;
  headers: Record<string, string>;
}

export interface ReadOpfsPreviewOptions {
  range?: string | null;
  ifNoneMatch?: string | null;
  urlEncoded?: boolean;
}

export type PreviewSliceSelector = (meta: {
  readonly size: number;
  readonly mtime: number;
}) => "skip" | PreviewByteRange | null;

export interface PreviewFileSlice {
  readonly size: number;
  readonly mtime: number;
  readonly data: ArrayBuffer | null;
}

export type PreviewFileReader = (
  canonicalRelPath: string,
  select: PreviewSliceSelector,
) => Promise<PreviewFileSlice | null>;

function encodeFreshBuffer(text: string): ArrayBuffer {
  const bytes = encoder.encode(text);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function textError(status: number, message: string): OpfsPreviewResponse {
  return {
    status,
    contentType: "text/plain; charset=utf-8",
    body: encodeFreshBuffer(message),
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  };
}

export async function servePreviewResource(
  resolveVirtualRoot: string | (() => Promise<string>),
  rawRelPath: string,
  reader: PreviewFileReader,
  options: ReadOpfsPreviewOptions = {},
): Promise<OpfsPreviewResponse> {
  const relPath = decodePreviewRelPath(rawRelPath, options.urlEncoded === true);
  if (relPath === null) {
    return textError(400, "Invalid path encoding");
  }
  if (options.urlEncoded === true && hasEncodedPathSeparator(rawRelPath)) {
    return textError(403, "Access denied");
  }

  if (isPreviewSdkRequest(relPath)) {
    return {
      status: 200,
      contentType: "application/javascript",
      body: encodeFreshBuffer(SDK_SOURCE),
      headers: buildPreviewSdkHeaders(),
    };
  }

  const virtualRoot =
    typeof resolveVirtualRoot === "function" ? await resolveVirtualRoot() : resolveVirtualRoot;

  let canonicalPath: string;
  try {
    canonicalPath = toProjectRelativePath(virtualRoot, relPath);
    const policy = serverAccessPolicy(virtualRoot);
    policy.assertRead(canonicalPath);
  } catch {
    return textError(403, "Access denied");
  }

  const ext = resolvePreviewExtension(canonicalPath);
  if (!ext) {
    return textError(403, "File type not allowed");
  }

  const isHtml = isPreviewHtmlExtension(ext);
  let chosenRange: PreviewByteRange | null = null;
  let notModified = false;
  let tooLarge = false;

  try {
    const slice = await reader(canonicalPath, (meta) => {
      chosenRange = null;
      notModified = false;
      tooLarge = false;
      if (isHtml && meta.size > PREVIEW_MAX_HTML_BYTES) {
        tooLarge = true;
        return "skip";
      }
      const etag = formatPreviewEtag(meta.size, meta.mtime);
      if (isPreviewNotModified(options.ifNoneMatch, etag)) {
        notModified = true;
        return "skip";
      }
      if (!isHtml && options.range) {
        const range = parseByteRange(options.range, meta.size);
        if (range) {
          chosenRange = range;
          return range;
        }
      }
      return null;
    });

    if (!slice) {
      return textError(404, "Not found");
    }

    if (tooLarge) {
      return textError(413, "HTML preview file too large");
    }

    const etag = formatPreviewEtag(slice.size, slice.mtime);
    if (notModified || slice.data === null) {
      return {
        status: 304,
        contentType: PREVIEW_CONTENT_TYPES[ext],
        body: new ArrayBuffer(0),
        headers: buildPreviewNotModifiedHeaders(etag),
      };
    }

    if (isHtml) {
      const source = decoder.decode(slice.data);
      const payload = injectPreviewSdk(source);
      return {
        status: 200,
        contentType: PREVIEW_CONTENT_TYPES[ext],
        body: encodeFreshBuffer(payload),
        headers: buildPreviewHtmlHeaders(ext, etag),
      };
    }

    const activeRange = chosenRange as PreviewByteRange | null;
    if (activeRange !== null) {
      return {
        status: 206,
        contentType: PREVIEW_CONTENT_TYPES[ext],
        body: slice.data,
        headers: buildPreviewAssetHeaders(ext, etag, { ...activeRange, totalSize: slice.size }),
      };
    }

    return {
      status: 200,
      contentType: PREVIEW_CONTENT_TYPES[ext],
      body: slice.data,
      headers: buildPreviewAssetHeaders(ext, etag),
    };
  } catch (err) {
    if ((err as { name?: unknown } | null)?.name === "NotFoundError") {
      return textError(404, "Not found");
    }
    return textError(503, "Resource temporarily unavailable");
  }
}

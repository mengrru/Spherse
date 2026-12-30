const CONTENT_RANGE_RE = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i;

export interface DownloadPreviewBlobOptions {
  readonly signal?: AbortSignal;
  readonly fetchFn?: typeof fetch;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const err = new Error("Download aborted");
  err.name = "AbortError";
  throw err;
}

export async function downloadPreviewBlob(
  url: string,
  options: DownloadPreviewBlobOptions = {},
): Promise<Blob> {
  const { signal, fetchFn = fetch } = options;
  const chunks: ArrayBuffer[] = [];
  let offset = 0;
  let totalSize: number | null = null;
  let expectedEtag: string | null = null;
  let contentType = "application/octet-stream";

  for (;;) {
    throwIfAborted(signal);
    const res = await fetchFn(url, {
      headers: { Range: `bytes=${offset}-` },
      ...(signal ? { signal } : {}),
    });
    throwIfAborted(signal);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const headerType = res.headers.get("content-type");
    if (chunks.length === 0 && headerType) {
      contentType = headerType.split(";", 1)[0].trim() || contentType;
    }
    if (res.status === 200) {
      if (chunks.length > 0) {
        throw new Error("Unexpected 200 response mid-range download");
      }
      const full = await res.arrayBuffer();
      throwIfAborted(signal);
      return new Blob([full], { type: contentType });
    }
    if (res.status !== 206) {
      throw new Error(`Unexpected HTTP ${res.status}`);
    }
    const contentRange = res.headers.get("content-range");
    const match = contentRange ? CONTENT_RANGE_RE.exec(contentRange.trim()) : null;
    if (!match) {
      throw new Error("Missing or invalid Content-Range header");
    }
    const start = Number(match[1]);
    const end = Number(match[2]);
    const total = Number(match[3]);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      start !== offset ||
      end < start ||
      end >= total
    ) {
      throw new Error("Invalid byte range bounds");
    }
    const chunkEtag = res.headers.get("etag");
    if (totalSize === null) {
      totalSize = total;
      expectedEtag = chunkEtag;
    } else if (totalSize !== total || (expectedEtag !== null && chunkEtag !== expectedEtag)) {
      throw new Error("File changed during download");
    }
    const chunk = await res.arrayBuffer();
    throwIfAborted(signal);
    if (chunk.byteLength !== end - start + 1) {
      throw new Error("Truncated byte range response");
    }
    chunks.push(chunk);
    offset = end + 1;
    if (offset >= totalSize) {
      return new Blob(chunks, { type: contentType });
    }
  }
}

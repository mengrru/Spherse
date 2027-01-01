import { describe, expect, it, vi } from "vitest";
import { downloadPreviewBlob } from "./preview-download";

describe("downloadPreviewBlob", () => {
  it("fetches and stitches multiple 206 byte-range chunks in order", async () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const range = new Headers(init?.headers).get("Range");
      const match = /^bytes=(\d+)-$/.exec(range ?? "");
      expect(match).not.toBeNull();
      const start = Number(match![1]);
      const end = Math.min(start + 3, payload.length - 1);
      return new Response(payload.subarray(start, end + 1), {
        status: 206,
        headers: {
          "Content-Type": "video/webm",
          "Content-Range": `bytes ${start}-${end}/${payload.length}`,
        },
      });
    });

    const blob = await downloadPreviewBlob("/api/projects/p1/preview/demo.webm", { fetchFn: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(blob.type).toBe("video/webm");
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([...payload]);
  });

  it("returns the full blob directly when the server responds with 200", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(new Uint8Array(0), {
        status: 200,
        headers: { "Content-Type": "video/mp4" },
      }),
    );

    const blob = await downloadPreviewBlob("/api/projects/p1/preview/empty.mp4", { fetchFn: fetchMock });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(blob.size).toBe(0);
  });

  it("throws when any response is non-2xx", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("unavailable", { status: 503 }));
    await expect(
      downloadPreviewBlob("/api/projects/p1/preview/demo.webm", { fetchFn: fetchMock }),
    ).rejects.toThrow("HTTP 503");
  });

  it("throws on missing, inconsistent, ETag-changed, or truncated Content-Range responses", async () => {
    const missingRange = vi.fn<typeof fetch>(async () => new Response("abc", { status: 206 }));
    await expect(
      downloadPreviewBlob("/api/projects/p1/preview/demo.webm", { fetchFn: missingRange }),
    ).rejects.toThrow("Missing or invalid Content-Range header");

    const badOffset = vi.fn<typeof fetch>(async () =>
      new Response("abc", {
        status: 206,
        headers: { "Content-Range": "bytes 5-7/10" },
      }),
    );
    await expect(
      downloadPreviewBlob("/api/projects/p1/preview/demo.webm", { fetchFn: badOffset }),
    ).rejects.toThrow("Invalid byte range bounds");

    const changedSize = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2]), {
          status: 206,
          headers: { "Content-Range": "bytes 0-1/5" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([3, 4]), {
          status: 206,
          headers: { "Content-Range": "bytes 2-3/6" },
        }),
      );
    await expect(
      downloadPreviewBlob("/api/projects/p1/preview/demo.webm", { fetchFn: changedSize }),
    ).rejects.toThrow("File changed during download");

    const changedEtag = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2]), {
          status: 206,
          headers: { "Content-Range": "bytes 0-1/4", ETag: '"4-100"' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([3, 4]), {
          status: 206,
          headers: { "Content-Range": "bytes 2-3/4", ETag: '"4-200"' },
        }),
      );
    await expect(
      downloadPreviewBlob("/api/projects/p1/preview/demo.webm", { fetchFn: changedEtag }),
    ).rejects.toThrow("File changed during download");

    const truncated = vi.fn<typeof fetch>(async () =>
      new Response(new Uint8Array([1]), {
        status: 206,
        headers: { "Content-Range": "bytes 0-3/4" },
      }),
    );
    await expect(
      downloadPreviewBlob("/api/projects/p1/preview/demo.webm", { fetchFn: truncated }),
    ).rejects.toThrow("Truncated byte range response");
  });

  it("aborts in-flight chunked download when AbortSignal fires", async () => {
    const ac = new AbortController();
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      expect(init?.signal).toBe(ac.signal);
      ac.abort();
      return new Response(new Uint8Array([1, 2]), {
        status: 206,
        headers: { "Content-Range": "bytes 0-1/4" },
      });
    });

    await expect(
      downloadPreviewBlob("/api/projects/p1/preview/demo.webm", {
        fetchFn: fetchMock,
        signal: ac.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

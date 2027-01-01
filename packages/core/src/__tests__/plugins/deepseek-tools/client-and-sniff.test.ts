import { describe, expect, it, vi } from "vitest";
import {
  escapeLinkText,
  escapeLinkUrl,
  extractEmbeddedError,
  postDeepSeekJson,
  postDeepSeekMultipart,
  sanitizeExternalUrl,
  scrubApiKey,
  toBlobPart,
  truncateText,
  validateHttpUrl,
} from "../../../plugins/deepseek-tools/client.js";
import {
  resolveOcrExtension,
  safeOcrUploadFilename,
  validateOcrFileMagic,
} from "../../../plugins/deepseek-tools/file-sniff.js";

describe("deepseek-tools client helpers", () => {
  describe("validateHttpUrl", () => {
    it("accepts public http and https URLs and returns normalized form", () => {
      expect(validateHttpUrl("  https://example.com/docs?a=1#top  ")).toBe(
        "https://example.com/docs?a=1#top",
      );
      expect(validateHttpUrl("http://93.184.216.34/page")).toBe("http://93.184.216.34/page");
    });

    it("rejects empty, whitespace, control characters, non-http protocols, and credentials", () => {
      expect(() => validateHttpUrl("")).toThrow(/empty/i);
      expect(() => validateHttpUrl("https://example.com/a b")).toThrow(/whitespace|control/i);
      expect(() => validateHttpUrl("https://example.com/\nfoo")).toThrow(/whitespace|control/i);
      expect(() => validateHttpUrl("file:///etc/passwd")).toThrow(/http/i);
      expect(() => validateHttpUrl("javascript:alert(1)")).toThrow(/http/i);
      expect(() => validateHttpUrl("https://user:pass@example.com/")).toThrow(/credentials/i);
      expect(() => validateHttpUrl("http://@example.com/")).toThrow(/credentials/i);
      expect(() => validateHttpUrl("HTTP://@example.com/")).toThrow(/credentials/i);
    });

    it("rejects localhost, .local, loopback, link-local, RFC1918, CGNAT, and IPv6 local addresses", () => {
      const blocked = [
        "http://localhost:3000/api",
        "http://LOCALHOST../api",
        "http://app.localhost/preview",
        "http://printer.local/status",
        "http://127.0.0.1:8080/preview/__ticket/secret",
        "http://127.1.2.3/",
        "http://0.0.0.0/",
        "http://10.0.0.5/",
        "http://172.16.0.1/",
        "http://172.31.255.254/",
        "http://192.168.1.10/",
        "http://169.254.169.254/latest/meta-data/",
        "http://100.64.0.1/",
        "http://255.255.255.255/",
        "http://[::1]:5173/",
        "http://[::]/",
        "http://[fe80::1]/",
        "http://[fc00::1]/",
        "http://[fd12:3456::1]/",
        "http://[::ffff:127.0.0.1]/",
        "http://[::ffff:10.0.0.1]/",
        "http://[::ffff:192.168.1.1]/",
        "http://[::127.0.0.1]/",
        "http://[::ffff:0:127.0.0.1]/",
      ];
      for (const url of blocked) {
        expect(() => validateHttpUrl(url), url).toThrow(/localhost|private/i);
      }
    });

    it("enforces max length after percent-encoding normalization", () => {
      const nonAscii = "https://example.com/" + "测".repeat(1000);
      expect(nonAscii.length).toBeLessThan(8192);
      expect(() => validateHttpUrl(nonAscii)).toThrow(/8192/);
    });
  });

  describe("sanitizeExternalUrl", () => {
    it("allows http/https and rejects javascript/data/control chars", () => {
      expect(sanitizeExternalUrl("https://cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
      expect(sanitizeExternalUrl("javascript:alert(1)")).toBeUndefined();
      expect(sanitizeExternalUrl("data:image/png;base64,AAA")).toBeUndefined();
      expect(sanitizeExternalUrl("https://example.com/a\nb")).toBeUndefined();
      expect(sanitizeExternalUrl(123)).toBeUndefined();
    });
  });

  describe("scrubApiKey & markdown escaping", () => {
    it("scrubs api keys of length >= 8 and leaves short keys alone", () => {
      expect(scrubApiKey("bad key sk-secret-123456", "sk-secret-123456")).toBe("bad key [redacted]");
      expect(scrubApiKey("short key abc", "abc")).toBe("short key abc");
    });

    it("escapes link text and URLs cleanly", () => {
      expect(escapeLinkText("Hello [World]\nTest")).toBe("Hello \\[World\\] Test");
      expect(escapeLinkUrl("https://en.wikipedia.org/wiki/Foo_(bar)")).toBe(
        "https://en.wikipedia.org/wiki/Foo_%28bar%29",
      );
      expect(truncateText("ab😀cd", 4)).toBe("ab…");
    });
  });

  describe("toBlobPart", () => {
    it("reuses full ArrayBuffer without copy and slices subviews safely", () => {
      const full = new Uint8Array([1, 2, 3, 4]);
      expect(toBlobPart(full)).toBe(full.buffer);

      const sub = full.subarray(1, 3);
      const part = toBlobPart(sub);
      expect(part).not.toBe(full.buffer);
      expect(Array.from(new Uint8Array(part))).toEqual([2, 3]);
    });
  });

  describe("postDeepSeekJson & postDeepSeekMultipart", () => {
    it("scrubs apiKey before truncating long error responses", async () => {
      const secret = "sk-very-secret-key-987654321";
      const longBody = "x".repeat(495) + secret + "y".repeat(50);
      const mockFetch = vi.fn().mockResolvedValue(new Response(longBody, { status: 401 }));

      await expect(
        postDeepSeekJson({
          path: "/search",
          apiKey: secret,
          body: {},
          fetch: mockFetch,
          timeoutMs: 5_000,
          label: "Web search",
        }),
      ).rejects.toThrow(/HTTP 401/);

      try {
        await postDeepSeekJson({
          path: "/search",
          apiKey: secret,
          body: {},
          fetch: mockFetch,
          timeoutMs: 5_000,
          label: "Web search",
        });
      } catch (err) {
        expect((err as Error).message).not.toContain("sk-very-secret");
      }
    });

    it("detects embedded error objects inside HTTP 200 responses and leading newlines", async () => {
      const mockFetch = vi.fn().mockResolvedValue(
        new Response('\n\n\n{"error":{"message":"OCR did not finish in time","code":"gateway_timeout_error"}}', {
          status: 200,
        }),
      );

      await expect(
        postDeepSeekMultipart({
          path: "/ocr",
          apiKey: "sk-12345678",
          formData: new FormData(),
          fetch: mockFetch,
          timeoutMs: 5_000,
          label: "OCR",
        }),
      ).rejects.toThrow("OCR failed: OCR did not finish in time");
    });

    it("reports clear error when response body is only keep-alive whitespace", async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response("\n\n\n", { status: 200 }));

      await expect(
        postDeepSeekMultipart({
          path: "/ocr",
          apiKey: "sk-12345678",
          formData: new FormData(),
          fetch: mockFetch,
          timeoutMs: 5_000,
          label: "OCR",
        }),
      ).rejects.toThrow(/empty response/i);
    });

    it("maps pre-aborted signal, in-flight abort, timeout, status hints, and invalid JSON cleanly", async () => {
      const preAborted = new AbortController();
      preAborted.abort();
      const mockFetch = vi.fn();

      await expect(
        postDeepSeekJson({
          path: "/fetch",
          apiKey: "sk-12345678",
          body: { url: "https://example.com" },
          fetch: mockFetch,
          signal: preAborted.signal,
          timeoutMs: 5_000,
          label: "Fetch URL",
        }),
      ).rejects.toThrow("Fetch URL was aborted.");
      expect(mockFetch).not.toHaveBeenCalled();

      const hangingFetch = vi.fn().mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          }),
      );
      await expect(
        postDeepSeekJson({
          path: "/fetch",
          apiKey: "sk-12345678",
          body: { url: "https://example.com" },
          fetch: hangingFetch,
          timeoutMs: 20,
          label: "Fetch URL",
        }),
      ).rejects.toThrow(/timed out/);

      const inFlightAc = new AbortController();
      const inFlightPromise = postDeepSeekJson({
        path: "/fetch",
        apiKey: "sk-12345678",
        body: { url: "https://example.com" },
        fetch: hangingFetch,
        signal: inFlightAc.signal,
        timeoutMs: 5_000,
        label: "Fetch URL",
      });
      inFlightAc.abort();
      await expect(inFlightPromise).rejects.toThrow("Fetch URL was aborted.");

      const empty404 = vi.fn().mockResolvedValue(new Response("", { status: 404 }));
      await expect(
        postDeepSeekJson({
          path: "/fetch",
          apiKey: "sk-12345678",
          body: {},
          fetch: empty404,
          timeoutMs: 5_000,
          label: "Fetch URL",
        }),
      ).rejects.toThrow(/HTTP 404.*Target resource/);

      const badJson = vi.fn().mockResolvedValue(new Response("not-json", { status: 200 }));
      await expect(
        postDeepSeekJson({
          path: "/fetch",
          apiKey: "sk-12345678",
          body: {},
          fetch: badJson,
          timeoutMs: 5_000,
          label: "Fetch URL",
        }),
      ).rejects.toThrow(/invalid JSON response/);
    });

    it("extracts string and object embedded errors", () => {
      expect(extractEmbeddedError({ error: "boom" })).toBe("boom");
      expect(extractEmbeddedError({ error: { code: "bad" } })).toBe("bad");
      expect(extractEmbeddedError({ ok: true })).toBeUndefined();
    });
  });
});

describe("file-sniff", () => {
  it("resolves only allowlisted OCR extensions", () => {
    expect(resolveOcrExtension("docs/report.PDF")).toBe("pdf");
    expect(resolveOcrExtension("slides/deck.pptx")).toBe("pptx");
    expect(resolveOcrExtension("scans/page.tiff")).toBe("tiff");
    expect(resolveOcrExtension(".env")).toBeNull();
    expect(resolveOcrExtension("config/secret.json")).toBeNull();
    expect(resolveOcrExtension("logo.svg")).toBeNull();
  });

  it("validates magic bytes per extension and rejects spoofed text files", () => {
    expect(validateOcrFileMagic("pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]))).toBe(
      "application/pdf",
    );
    expect(validateOcrFileMagic("pdf", new TextEncoder().encode("SECRET=123"))).toBeNull();

    expect(
      validateOcrFileMagic("doc", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
    ).toBe("application/msword");
    expect(
      validateOcrFileMagic("ppt", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
    ).toBe("application/vnd.ms-powerpoint");

    expect(validateOcrFileMagic("docx", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14]))).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(validateOcrFileMagic("pptx", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14]))).toBe(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    );
    expect(validateOcrFileMagic("docx", new TextEncoder().encode("not a zip"))).toBeNull();

    expect(validateOcrFileMagic("png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      "image/png",
    );
    expect(validateOcrFileMagic("bmp", new Uint8Array([0x42, 0x4d, 0x00, 0x00]))).toBe("image/bmp");
    expect(validateOcrFileMagic("tif", new Uint8Array([0x49, 0x49, 0x2a, 0x00]))).toBe("image/tiff");
    expect(validateOcrFileMagic("tiff", new Uint8Array([0x4d, 0x4d, 0x00, 0x2a]))).toBe("image/tiff");
    expect(safeOcrUploadFilename("pdf")).toBe("document.pdf");
    expect(safeOcrUploadFilename("png", "image/jpeg")).toBe("document.jpg");
  });
});

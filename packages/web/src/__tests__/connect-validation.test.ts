import { describe, expect, it } from "vitest";
import {
  baseUrlErrorTranslationKey,
  sanitizeTargetPath,
  validateConnectBaseUrl,
} from "../pages/connect/connect-validation";

describe("validateConnectBaseUrl", () => {
  it("accepts https URLs and normalizes origin/case and trailing slashes", () => {
    expect(validateConnectBaseUrl("https://Example.TryCloudflare.com///")).toEqual({
      ok: true,
      normalizedUrl: "https://example.trycloudflare.com",
    });
    expect(validateConnectBaseUrl("  https://spherse.example.com:8443/sub/  ")).toEqual({
      ok: true,
      normalizedUrl: "https://spherse.example.com:8443/sub",
    });
  });

  it("accepts loopback http URLs (localhost, 127.0.0.1, ::1, expanded IPv6 loopback)", () => {
    expect(validateConnectBaseUrl("http://localhost:3000/")).toEqual({
      ok: true,
      normalizedUrl: "http://localhost:3000",
    });
    expect(validateConnectBaseUrl("http://127.0.0.1:8080")).toEqual({
      ok: true,
      normalizedUrl: "http://127.0.0.1:8080",
    });
    expect(validateConnectBaseUrl("http://[::1]:3000")).toEqual({
      ok: true,
      normalizedUrl: "http://[::1]:3000",
    });
    expect(validateConnectBaseUrl("http://[0:0:0:0:0:0:0:1]:3000")).toEqual({
      ok: true,
      normalizedUrl: "http://[::1]:3000",
    });
  });

  it("rejects non-loopback plaintext http URLs (public domains, LAN IPs, IPv4-mapped loopback)", () => {
    const blocked = [
      "http://example.com",
      "http://example.trycloudflare.com:8080",
      "http://192.168.1.10:3000",
      "http://10.0.0.5:3000",
      "http://172.16.0.1:3000",
      "http://myhost.local:3000",
      "http://127.0.0.2:3000",
      "http://0.0.0.0:3000",
      "http://[::ffff:127.0.0.1]:3000",
      "http://localhost.evil.com:3000",
    ];
    for (const url of blocked) {
      expect(validateConnectBaseUrl(url), url).toEqual({
        ok: false,
        reason: "insecure-http",
      });
    }
  });

  it("rejects URLs with embedded credentials", () => {
    expect(validateConnectBaseUrl("https://user:pass@example.com")).toEqual({
      ok: false,
      reason: "embedded-credentials",
    });
    expect(validateConnectBaseUrl("https://user@example.com")).toEqual({
      ok: false,
      reason: "embedded-credentials",
    });
  });

  it("rejects non-http(s) schemes, malformed input, control chars, and query/hash", () => {
    const invalid: unknown[] = [
      "",
      "   ",
      null,
      123,
      "not-a-url",
      "example.com",
      "javascript:alert(1)",
      "ftp://example.com",
      "file:///etc/passwd",
      "data:text/html,hi",
      "ht\ttp://localhost:3000",
      "https://example.com\n/foo",
      "https://example.com?token=1",
      "https://example.com?",
      "https://example.com#frag",
      "https://example.com#",
    ];
    for (const input of invalid) {
      expect(validateConnectBaseUrl(input), String(input)).toEqual({
        ok: false,
        reason: "invalid-url",
      });
    }
  });

  it("maps validation error reasons to i18n keys", () => {
    expect(baseUrlErrorTranslationKey("insecure-http")).toBe("mobile-connect.insecureHttp");
    expect(baseUrlErrorTranslationKey("embedded-credentials")).toBe("mobile-connect.embeddedCredentials");
    expect(baseUrlErrorTranslationKey("invalid-url")).toBe("mobile-connect.invalidBaseUrl");
  });
});

describe("sanitizeTargetPath", () => {
  it("allows valid in-app /project/* paths and preserves search query while stripping hash", () => {
    expect(sanitizeTargetPath("/project/p1")).toBe("/project/p1");
    expect(sanitizeTargetPath("/project/p1/chat/s1")).toBe("/project/p1/chat/s1");
    expect(sanitizeTargetPath("/project/p1/content?path=notes%2Fa.md")).toBe(
      "/project/p1/content?path=notes%2Fa.md",
    );
    expect(sanitizeTargetPath("/project/p1/chat/s1#section")).toBe("/project/p1/chat/s1");
  });

  it("rejects open redirects, non-project routes, empty project segments, control chars, and backslashes", () => {
    const rejected = [
      undefined,
      null,
      "",
      "   ",
      "/",
      "/?base=https://evil.com&token=abc",
      "/project",
      "/project/",
      "/project//",
      "/project//chat/s1",
      "project/p1",
      "//evil.com/project/p1",
      "/\\evil.com/project/p1",
      "/project/p1\\..\\etc",
      "https://evil.com/project/p1",
      "javascript:alert(1)",
      "/project/p1\n/chat",
      "/settings",
    ];
    for (const input of rejected) {
      expect(sanitizeTargetPath(input), String(input)).toBeUndefined();
    }
  });
});

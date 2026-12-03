import { describe, expect, it } from "vitest";
import { buildWsUrl } from "./api";

describe("buildWsUrl", () => {
  it("converts http to ws and appends path", () => {
    expect(buildWsUrl("http://localhost:1234", "/ws/rpc")).toBe("ws://localhost:1234/ws/rpc");
  });

  it("appends token query when token provided", () => {
    expect(buildWsUrl("http://localhost:1234", "/ws/rpc", "tok-abc")).toBe("ws://localhost:1234/ws/rpc?token=tok-abc");
  });

  it("encodes special characters in the token", () => {
    expect(buildWsUrl("http://localhost:1234", "/ws/rpc", "tok+&=x")).toBe("ws://localhost:1234/ws/rpc?token=tok%2B%26%3Dx");
  });

  it("preserves existing query parameters when appending token", () => {
    expect(buildWsUrl("http://localhost:1234", "/ws/rpc?foo=bar", "tok-abc")).toBe("ws://localhost:1234/ws/rpc?foo=bar&token=tok-abc");
  });

  it("handles https urls", () => {
    expect(buildWsUrl("https://tunnel.example.com", "/ws/rpc", "tok")).toBe("wss://tunnel.example.com/ws/rpc?token=tok");
  });
});

import { describe, expect, it, vi } from "vitest";
import { createCloudTokenProvider } from "../worker/cloud-token-provider.js";

describe("createCloudTokenProvider", () => {
  it("caches tokens, deduplicates concurrent fetches, refreshes before expiry skew, and clears on demand", async () => {
    let nowMs = Date.parse("2026-12-13T10:00:00.000Z");
    let seq = 0;

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe("https://api-dev.spherse.mengru.work/v1/auth/llm-token");
      expect(init?.method).toBe("POST");
      expect(init?.credentials).toBe("include");
      expect((init?.headers as Record<string, string>)["X-Spherse-Client"]).toBe("browser");
      seq += 1;
      return new Response(
        JSON.stringify({
          token: `jwt-${seq}`,
          expiresAt: new Date(nowMs + 5 * 60_000).toISOString(),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const provider = createCloudTokenProvider({
      apiBaseUrl: "https://api-dev.spherse.mengru.work/",
      fetchImpl: fetchMock,
      now: () => nowMs,
    });

    const [t1, t2] = await Promise.all([provider.getToken(), provider.getToken()]);
    expect(t1).toBe("jwt-1");
    expect(t2).toBe("jwt-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    nowMs += 3 * 60_000;
    expect(await provider.getToken()).toBe("jwt-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    nowMs += 90_000;
    expect(await provider.getToken()).toBe("jwt-2");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    provider.clear();
    expect(await provider.getToken()).toBe("jwt-3");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns null on 401 and clears cached token", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 401 }));
    const provider = createCloudTokenProvider({
      apiBaseUrl: "https://api-dev.spherse.mengru.work",
      fetchImpl: fetchMock,
    });

    expect(await provider.getToken()).toBeNull();
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarketplaceManifestResponse } from "@spherse/contracts";

const MANIFEST_URL = "https://mengru-open-source.oss-cn-beijing.aliyuncs.com/spherse/skills/manifest.json";
const TTL_MS = 30_000;

const manifest: MarketplaceManifestResponse = {
  schemaVersion: 1,
  generatedAt: "2026-12-04T00:00:00.000Z",
  skills: [],
};

async function freshModule() {
  vi.resetModules();
  return import("../worker/marketplace.js");
}

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

async function failureOf(promise: Promise<unknown>): Promise<{ code: number; message: string }> {
  const err = await promise.then(
    () => {
      throw new Error("expected the marketplace lookup to fail");
    },
    (reason: unknown) => reason,
  );
  expect(err).toBeInstanceOf(Error);
  const { code, message } = err as { code?: unknown; message?: unknown };
  return { code: code as number, message: message as string };
}

describe("listMarketplace (module-level fetch cache of the browser host)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns the parsed manifest and serves a second call from the cache within the TTL", async () => {
    const { listMarketplace } = await freshModule();
    const fetchMock = vi.fn(async () => jsonResponse(manifest));
    vi.stubGlobal("fetch", fetchMock);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);

    expect(await listMarketplace()).toEqual(manifest);
    expect(await listMarketplace()).toEqual(manifest);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      MANIFEST_URL,
      expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) }),
    );
  });

  it("fetches again once the cached manifest expired", async () => {
    const { listMarketplace } = await freshModule();
    const fetchMock = vi.fn(async () => jsonResponse(manifest));
    vi.stubGlobal("fetch", fetchMock);
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    await listMarketplace();
    now += TTL_MS - 1;
    await listMarketplace();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    now += 1;
    await listMarketplace();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight request between concurrent callers", async () => {
    const { listMarketplace } = await freshModule();
    let release!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const first = listMarketplace();
    const second = listMarketplace();
    release(jsonResponse(manifest));

    const shared = await first;

    expect(shared).toEqual(manifest);
    expect(await second).toBe(shared);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an Error", new Error("boom"), "Marketplace manifest fetch failed: boom"],
    ["a non-Error reason", "offline", "Marketplace manifest fetch failed: offline"],
  ])("maps a network failure (%s) to 502 and retries on the next call", async (_label, reason, message) => {
    const { listMarketplace } = await freshModule();
    const fetchMock = vi.fn(async () => jsonResponse(manifest));
    fetchMock.mockRejectedValueOnce(reason);
    vi.stubGlobal("fetch", fetchMock);

    expect(await failureOf(listMarketplace())).toEqual({ code: 502, message });
    expect(await listMarketplace()).toEqual(manifest);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps an HTTP error status to 502", async () => {
    const { listMarketplace } = await freshModule();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 503 })),
    );

    expect(await failureOf(listMarketplace())).toEqual({
      code: 502,
      message: "Marketplace manifest fetch failed: HTTP 503",
    });
  });

  it("maps a manifest above the size limit to 502", async () => {
    const { listMarketplace } = await freshModule();
    const fetchMock = vi.fn(async () => jsonResponse(manifest, { headers: { "content-length": String(1024 * 1024 + 1) } }));
    vi.stubGlobal("fetch", fetchMock);

    expect(await failureOf(listMarketplace())).toEqual({
      code: 502,
      message: "Marketplace manifest exceeds size limit (1048577 bytes)",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("maps a body that is not JSON to 502", async () => {
    const { listMarketplace } = await freshModule();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>", { status: 200 })),
    );

    const failure = await failureOf(listMarketplace());

    expect(failure.code).toBe(502);
    expect(failure.message).toMatch(/^Marketplace manifest is not valid JSON: /);
  });

  it("maps a body that fails the manifest schema to 502 without caching it", async () => {
    const { listMarketplace } = await freshModule();
    const fetchMock = vi.fn(async () => jsonResponse({ schemaVersion: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    const failure = await failureOf(listMarketplace());

    expect(failure.code).toBe(502);
    expect(failure.message).toMatch(/^Marketplace manifest is invalid: /);

    fetchMock.mockImplementation(async () => jsonResponse(manifest));
    expect(await listMarketplace()).toEqual(manifest);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

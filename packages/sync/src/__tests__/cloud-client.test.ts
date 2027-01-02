import { describe, expect, it, vi } from "vitest";
import { CloudSyncHttpError, createHttpCloudSyncClient } from "../cloud-client.js";
import { sha256Hex } from "../hash.js";

const enc = new TextEncoder();

describe("createHttpCloudSyncClient", () => {
  it("sends credentials, X-Spherse-Client on mutations, auth headers, and validates responses", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init });
      if (url.endsWith("/v1/spaces") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            space: {
              id: "11111111-1111-4111-8111-111111111111",
              name: "My Space",
              role: "owner",
              headRevision: 0,
              storageBytes: 0,
              activeFileCount: 0,
              createdAt: "2027-01-02T00:00:00Z",
              updatedAt: "2027-01-02T00:00:00Z",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 204 });
    });

    const client = createHttpCloudSyncClient({
      apiBaseUrl: "https://api.example.com/",
      getAuthHeaders: () => ({ Authorization: "Bearer test-token" }),
      fetchImpl: fetchMock,
    });

    const created = await client.createSpace("My Space");
    expect(created.space.name).toBe("My Space");
    expect(calls[0].url).toBe("https://api.example.com/v1/spaces");
    expect(calls[0].init?.credentials).toBe("include");
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers["X-Spherse-Client"]).toBe("browser");
    expect(headers.Authorization).toBe("Bearer test-token");

    await client.deleteSpace(created.space.id);
    expect(calls[1].init?.method).toBe("DELETE");
  });

  it("parses 409 revision_conflict and generic error envelopes into CloudSyncHttpError", async () => {
    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : "";
      if (url.includes("/commits")) {
        return new Response(
          JSON.stringify({
            error: { code: "revision_conflict", message: "Stale base revision" },
            headRevision: 7,
            conflicts: ["notes.md"],
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ error: { code: "space_not_found", message: "Space missing" } }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    });

    const client = createHttpCloudSyncClient({
      apiBaseUrl: "https://api.example.com",
      fetchImpl: fetchMock,
    });

    await expect(
      client.commit("11111111-1111-4111-8111-111111111111", {
        baseRevision: 5,
        idempotencyKey: "k1",
        deviceId: "d1",
        ops: [],
      }),
    ).rejects.toMatchObject({
      name: "CloudSyncHttpError",
      status: 409,
      code: "revision_conflict",
      headRevision: 7,
      conflicts: ["notes.md"],
    });

    await expect(client.getSpace("11111111-1111-4111-8111-111111111111")).rejects.toMatchObject({
      status: 404,
      code: "space_not_found",
      message: "Space missing",
    });
  });

  it("strips Content-Length on blob PUT and verifies SHA-256 checksum on blob GET", async () => {
    const payload = enc.encode("hello blob bytes");
    const expectedSha = await sha256Hex(payload);
    let capturedHeaders: Record<string, string> | undefined;

    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : "";
      if (init?.method === "PUT") {
        capturedHeaders = init.headers as Record<string, string>;
        return new Response(null, { status: 200 });
      }
      if (url.includes("/corrupt")) {
        return new Response(enc.encode("tampered bytes"), { status: 200 });
      }
      return new Response(payload, { status: 200 });
    });

    const client = createHttpCloudSyncClient({
      apiBaseUrl: "https://api.example.com",
      fetchImpl: fetchMock,
    });

    await client.uploadBlob(
      "https://r2.example.com/put",
      {
        "Content-Type": "application/octet-stream",
        "Content-Length": "16",
        "x-amz-checksum-sha256": "abc=",
      },
      payload,
    );
    expect(capturedHeaders).toEqual({
      "Content-Type": "application/octet-stream",
      "x-amz-checksum-sha256": "abc=",
    });

    const okBytes = await client.downloadBlob("https://r2.example.com/good", expectedSha);
    expect(okBytes).toEqual(payload);

    await expect(
      client.downloadBlob("https://r2.example.com/corrupt", expectedSha),
    ).rejects.toBeInstanceOf(CloudSyncHttpError);
  });
});

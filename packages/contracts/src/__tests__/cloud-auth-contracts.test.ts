import { describe, expect, it } from "vitest";
import { parseCloudAuthMeResponse, parseContract, schemas } from "../index.js";

describe("cloud-auth contracts", () => {
  it("accepts signed-out payload", () => {
    const payload = { authenticated: false };
    expect(parseCloudAuthMeResponse(payload)).toEqual(payload);
  });

  it("accepts signed-in payload with full user fields", () => {
    const payload = {
      authenticated: true,
      user: {
        id: "user-123",
        email: "alice@example.com",
        displayName: "Alice",
        avatarUrl: "https://avatars.githubusercontent.com/u/1",
        provider: "github",
      },
    };
    expect(parseCloudAuthMeResponse(payload)).toEqual(payload);
  });

  it("accepts signed-in payload when nullable fields are explicit null (matching Go JSON)", () => {
    const payload = {
      authenticated: true,
      user: {
        id: "u-1",
        email: null,
        displayName: null,
        avatarUrl: null,
        provider: "github",
      },
    };
    expect(parseCloudAuthMeResponse(payload)).toEqual(payload);
  });

  it("rejects signed-in payload with omitted nullable fields or invalid shapes", () => {
    for (const payload of [
      { authenticated: true },
      { authenticated: true, user: { id: "u-1", provider: "github" } },
      {
        authenticated: true,
        user: {
          id: "",
          email: null,
          displayName: null,
          avatarUrl: null,
          provider: "github",
        },
      },
      { authenticated: "yes" },
      null,
    ]) {
      expect(() => parseCloudAuthMeResponse(payload)).toThrow(/Invalid payload/);
    }
  });

  it("validates structured cloud auth error responses", () => {
    const errPayload = {
      error: {
        code: "auth_upstream_unavailable",
        message: "Authentication service temporarily unavailable",
      },
    };
    expect(parseContract(schemas.cloudAuthErrorResponse, errPayload)).toEqual(errPayload);
    expect(() => parseContract(schemas.cloudAuthErrorResponse, { error: "string" })).toThrow(/Invalid payload/);
  });
});

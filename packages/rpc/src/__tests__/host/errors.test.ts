import { describe, expect, it } from "vitest";
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from "@spherse/core";
import { RpcAppError, toAppError } from "../../host/errors.js";

describe("toAppError", () => {
  it("returns an RpcAppError unchanged, keeping its code and data", () => {
    const error = new RpcAppError(409, "version conflict", { code: "version_conflict" });

    expect(toAppError(error)).toBe(error);
    expect([error.code, error.message, error.data]).toEqual([409, "version conflict", { code: "version_conflict" }]);
  });

  it("maps the core error classes to their wire codes and keeps the message", () => {
    expect(toAppError(new NotFoundError("Session not found"))).toMatchObject({ code: 100, message: "Session not found" });
    expect(toAppError(new AccessDeniedError("Access denied"))).toMatchObject({ code: 101, message: "Access denied" });
    expect(toAppError(new ConflictError("already running"))).toMatchObject({ code: 102, message: "already running" });
    expect(toAppError(new ValidationError("bad input"))).toMatchObject({ code: -32602, message: "bad input" });
  });

  it.each([
    [404, 100],
    [401, 101],
    [403, 101],
    [409, 102],
    [400, -32602],
    [500, -32603],
  ] as const)("maps an error with statusCode %s to %s", (statusCode, code) => {
    expect(toAppError(Object.assign(new Error("mapped"), { statusCode }))).toMatchObject({ code, message: "mapped" });
  });

  it("maps anything else to -32603", () => {
    expect(toAppError(new Error("boom"))).toMatchObject({ code: -32603, message: "boom" });
    expect(toAppError("plain text")).toMatchObject({ code: -32603, message: "plain text" });
  });
});

import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { parseContract, rpcMethodSchemas, schemas } from "../index.js";

const { params, result } = rpcMethodSchemas["connection.capabilities"];

describe("connection.capabilities contract", () => {
  it("takes an empty params object", () => {
    expect(Value.Check(params, {})).toBe(true);
    expect(Value.Check(params, undefined)).toBe(false);
    expect(Value.Check(params, "connection")).toBe(false);
  });

  it("accepts host-level and per-project method lists, including empty ones", () => {
    const payload = {
      app: ["connection.info", "chat.send"],
      projects: [{ projectId: "p1", methods: ["agents.list", "sessions.get"] }],
    };

    expect(parseContract(result, payload)).toEqual(payload);
    expect(parseContract(result, { app: [], projects: [] })).toEqual({ app: [], projects: [] });
  });

  it("rejects payloads that do not match the declared shape", () => {
    for (const payload of [
      { app: ["connection.info"] },
      { projects: [] },
      { app: "connection.info", projects: [] },
      { app: [1], projects: [] },
      { app: [], projects: [{ projectId: "p1" }] },
      { app: [], projects: [{ methods: ["agents.list"] }] },
      { app: [], projects: [{ projectId: "p1", methods: "agents.list" }] },
    ]) {
      expect(() => parseContract(result, payload)).toThrow(/Invalid payload/);
    }
  });

  it("is the fourth connection method and binds the domain schema", () => {
    expect(Object.keys(rpcMethodSchemas).filter((method) => method.startsWith("connection."))).toEqual([
      "connection.info",
      "connection.projects",
      "connection.projectInfo",
      "connection.capabilities",
    ]);
    expect(result).toBe(schemas.connectionCapabilitiesResponse);
  });
});

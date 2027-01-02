import { describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import {
  busScope,
  parseBusScope,
  parseContract,
  rpcMethodSchemas,
  schemas,
} from "../index.js";

describe("cloud sync RPC & bus contracts", () => {
  it("round-trips bus:{projectId}:sync scopes", () => {
    const scope = busScope("proj-1", "sync");
    expect(scope).toBe("bus:proj-1:sync");
    expect(parseBusScope(scope)).toEqual({ projectId: "proj-1", channel: "sync" });
    expect(parseBusScope("bus:proj-1:unknown")).toBeNull();
  });

  it("validates syncBusEvent status and pulled variants and rejects malformed payloads", () => {
    const statusPayload = {
      type: "status" as const,
      payload: {
        phase: "idle" as const,
        cloudSpaceId: "sp-1",
        cloudSpaceName: "Demo",
        role: "owner" as const,
        lastSyncedRevision: 2,
        lastSyncedAt: 1_700_000_000_000,
        pendingConflicts: [],
        skippedOversized: [],
        quota: null,
        lastError: null,
      },
    };
    const pulledPayload = {
      type: "pulled" as const,
      payload: { paths: ["notes/a.md"], headRevision: 3 },
    };

    expect(parseContract(schemas.syncBusEvent, statusPayload)).toEqual(statusPayload);
    expect(parseContract(schemas.syncBusEvent, pulledPayload)).toEqual(pulledPayload);
    expect(() =>
      parseContract(schemas.syncBusEvent, { type: "pulled", payload: { paths: "not-array" } }),
    ).toThrow(/Invalid payload/);
    expect(() =>
      parseContract(schemas.syncStatusSnapshot, { ...statusPayload.payload, phase: "bogus" }),
    ).toThrow(/Invalid payload/);
  });

  it("enforces strict params schemas for sync.* RPC methods", () => {
    expect(
      Value.Check(rpcMethodSchemas["sync.resolveConflict"].params, {
        projectId: "p1",
        canonicalPath: "notes.md",
        choice: "keep-local",
      }),
    ).toBe(true);
    expect(
      Value.Check(rpcMethodSchemas["sync.resolveConflict"].params, {
        projectId: "p1",
        canonicalPath: "notes.md",
        choice: "invalid-choice",
      }),
    ).toBe(false);
    expect(
      Value.Check(rpcMethodSchemas["sync.pullCloudSpace"].params, {
        cloudSpaceId: "sp-1",
        extra: true,
      }),
    ).toBe(false);
    expect(Value.Check(rpcMethodSchemas["sync.listCloudSpaces"].params, {})).toBe(true);
    expect(Value.Check(rpcMethodSchemas["sync.onForegroundResume"].params, { extra: 1 })).toBe(
      false,
    );
  });
});

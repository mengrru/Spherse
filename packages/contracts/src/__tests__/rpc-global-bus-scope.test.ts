import { describe, expect, it } from "vitest";
import * as contracts from "../index.js";
import * as rpc from "../rpc.js";

describe("GLOBAL_BUS_PROJECT_ID", () => {
  it("is exported from the package entry with its wire value", () => {
    expect(contracts.GLOBAL_BUS_PROJECT_ID).toBe("__global__");
    expect(rpc.GLOBAL_BUS_PROJECT_ID).toBe(contracts.GLOBAL_BUS_PROJECT_ID);
    expect(Object.keys(contracts)).toEqual(expect.arrayContaining(["GLOBAL_BUS_PROJECT_ID"]));
  });

  it("snapshots the runtime exports of the rpc scope module", () => {
    expect(Object.keys(rpc).sort()).toEqual([
      "BUS_CHANNELS",
      "GLOBAL_BUS_PROJECT_ID",
      "RPC_PROTOCOL_VERSION",
      "RpcErrorCode",
      "busScope",
      "chatScope",
      "isRpcPongFrame",
      "parseBusScope",
      "parseChatScope",
      "parseRpcClientFrame",
      "parseRpcServerFrame",
      "rpcClientFrame",
      "rpcMethodName",
      "rpcServerFrame",
      "schemas",
    ]);
  });

  it("round-trips through bus scopes and stays distinct from a project id", () => {
    const scope = contracts.busScope(contracts.GLOBAL_BUS_PROJECT_ID, "debug");

    expect(scope).toBe("bus:__global__:debug");
    expect(contracts.parseBusScope(scope)).toEqual({ projectId: "__global__", channel: "debug" });
    expect(contracts.parseBusScope(contracts.busScope("proj-1", "debug"))).toEqual({
      projectId: "proj-1",
      channel: "debug",
    });
  });
});

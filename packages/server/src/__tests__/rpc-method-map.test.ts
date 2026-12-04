import { describe, expect, it } from "vitest";
import { rpcMethodSchemas } from "@spherse/contracts";
import { appRpcGroups, projectRpcGroups } from "../rpc/groups.js";
import { marketplaceGroup } from "../rpc/marketplace-group.js";
import { skillsInstallGroup } from "../rpc/skills-install-group.js";

const SERVER_ONLY_GROUPS = [skillsInstallGroup, marketplaceGroup];

describe("server rpc method map guard", () => {
  it("server-only methods are covered by the contract map", () => {
    for (const group of SERVER_ONLY_GROUPS) {
      for (const key of group.methodSchemas.keys()) {
        expect(
          (rpcMethodSchemas as Record<string, unknown>)[key],
          `missing map entry for server method ${key}`,
        ).toBeDefined();
      }
    }
  });

  it("server-only params schemas stay identical to the contract map", () => {
    for (const group of SERVER_ONLY_GROUPS) {
      for (const [key, schema] of group.methodSchemas) {
        expect(schema.params, `params schema drift for ${key}`).toEqual(
          rpcMethodSchemas[key as keyof typeof rpcMethodSchemas].params,
        );
      }
    }
  });

  it("mounts the server-only groups at their designated tier", () => {
    expect(projectRpcGroups).toContain(skillsInstallGroup);
    expect(appRpcGroups).toContain(marketplaceGroup);
    expect(skillsInstallGroup).toMatchObject({ name: "rpc-skills-install", inject: ["project"], optional: false });
    expect(marketplaceGroup).toMatchObject({ name: "rpc-marketplace", optional: false });
    expect(marketplaceGroup.inject).toBeUndefined();
  });
});

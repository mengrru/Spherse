import { describe, expect, it } from "vitest";
import { rpcMethodSchemas } from "@spherse/contracts";
import { appRpcGroups, projectRpcChannels, projectRpcGroups, projectRpcConfig } from "../rpc/groups.js";
import { fsWatchChannel } from "../rpc/fs-watch-channel.js";
import { marketplaceGroup } from "../rpc/marketplace-group.js";
import { skillsInstallGroup } from "../rpc/skills-install-group.js";

const SERVER_ONLY_GROUPS = [skillsInstallGroup, marketplaceGroup];
const SERVER_ONLY_METHODS = SERVER_ONLY_GROUPS.flatMap((group) => [...group.methodSchemas.keys()]);

const BROWSER_ONLY = [
  "attachments.upload",
  "attachments.delete",
  "browser.createProject",
  "browser.removeProject",
];

const SERVER_METHODS = [...appRpcGroups, ...projectRpcGroups].flatMap((group) => [...group.methodSchemas.keys()]);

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

  it("server-only methods are exactly the five the design assigns to the server host", () => {
    expect([...SERVER_ONLY_METHODS].sort()).toEqual(
      [
        "skills.install",
        "skills.installMarketplace",
        "marketplace.projects",
        "marketplace.installProject",
        "marketplace.prompts",
      ].sort(),
    );
  });

  it("serves the 74 base and 5 server-only methods exactly once, with the contract map's params", () => {
    expect(SERVER_METHODS).toHaveLength(79);
    expect(new Set(SERVER_METHODS).size).toBe(79);
    expect(SERVER_METHODS).toEqual(expect.arrayContaining([...SERVER_ONLY_METHODS, "connection.capabilities"]));
    for (const group of [...appRpcGroups, ...projectRpcGroups]) {
      for (const [key, schema] of group.methodSchemas) {
        expect(rpcMethodSchemas, `no contract map entry for ${key}`).toHaveProperty(key);
        expect(schema.params, `params schema drift for ${key}`).toEqual(
          rpcMethodSchemas[key as keyof typeof rpcMethodSchemas].params,
        );
      }
    }
  });

  it("leaves exactly the four browser-only methods out of the server's method map", () => {
    const served = new Set(SERVER_METHODS);
    const unserved = Object.keys(rpcMethodSchemas).filter((method) => !served.has(method));

    expect(unserved.sort()).toEqual([...BROWSER_ONLY].sort());
  });

  it("wires the project-level host components through the shared project config", () => {
    expect(projectRpcChannels).toContain(fsWatchChannel);
    expect(fsWatchChannel).toMatchObject({ name: "rpc-fs-watch", inject: ["project"], optional: false, channelNames: ["fs-watch"] });
    expect(projectRpcConfig).toEqual({
      skillsMarketplace: expect.objectContaining({ getManifest: expect.any(Function), downloadZip: expect.any(Function) }),
      fsWatch: { acquireFsWatch: expect.any(Function), releaseFsWatch: expect.any(Function) },
    });
  });
});

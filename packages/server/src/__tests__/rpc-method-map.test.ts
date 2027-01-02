import { describe, expect, it } from "vitest";
import { rpcMethodSchemas } from "@spherse/contracts";
import { busFsWatchChannel } from "@spherse/rpc/bus";
import { marketplaceGroup, skillsMarketplaceInstallGroup } from "@spherse/rpc/methods";
import { appRpcGroups, projectRpcChannels, projectRpcGroups, projectRpcConfig } from "../rpc/groups.js";
import { imagesExportGroup } from "../rpc/images-export-group.js";
import { skillsInstallGroup } from "../rpc/skills-install-group.js";

const SERVER_ONLY_GROUPS = [skillsInstallGroup, imagesExportGroup];
const SERVER_ONLY_METHODS = SERVER_ONLY_GROUPS.flatMap((group) => [...group.methodSchemas.keys()]);

const BROWSER_ONLY = [
  "attachments.upload",
  "content.upload",
  "browser.createProject",
  "browser.importProject",
  "browser.removeProject",
  "browser.deleteProject",
];

const STAGE_A1_UNMOUNTED_SYNC = [
  "sync.getStatus",
  "sync.enable",
  "sync.bind",
  "sync.unbind",
  "sync.deleteCloudSpace",
  "sync.syncNow",
  "sync.resolveConflict",
  "sync.listCloudSpaces",
  "sync.pullCloudSpace",
  "sync.onForegroundResume",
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
        expect(schema.params, `params schema drift for ${key}`).toBe(
          rpcMethodSchemas[key as keyof typeof rpcMethodSchemas].params,
        );
      }
    }
  });

  it("mounts the server-only and shared marketplace groups at their designated tier", () => {
    expect(projectRpcGroups).toContain(skillsInstallGroup);
    expect(projectRpcGroups).toContain(imagesExportGroup);
    expect(projectRpcGroups).toContain(skillsMarketplaceInstallGroup);
    expect(appRpcGroups).toContain(marketplaceGroup);
    expect(skillsInstallGroup).toMatchObject({ name: "rpc-skills-install", inject: ["project"], optional: false });
    expect(imagesExportGroup).toMatchObject({ name: "rpc-images-export", inject: ["project"], optional: false });
    expect(skillsMarketplaceInstallGroup).toMatchObject({
      name: "rpc-skills-marketplace-install",
      inject: ["project"],
      optional: false,
    });
    expect(marketplaceGroup).toMatchObject({ name: "rpc-marketplace", optional: false });
    expect(marketplaceGroup.inject).toBeUndefined();
  });

  it("server-only methods are exactly the ones the design assigns to the server host", () => {
    expect([...SERVER_ONLY_METHODS].sort()).toEqual(["images.export", "skills.install"]);
  });

  it("serves the 87 base and 2 server-only methods exactly once, with the contract map's params", () => {
    expect(SERVER_METHODS).toHaveLength(89);
    expect(new Set(SERVER_METHODS).size).toBe(89);
    expect(SERVER_METHODS).toEqual(expect.arrayContaining([...SERVER_ONLY_METHODS, "connection.capabilities"]));
    for (const group of [...appRpcGroups, ...projectRpcGroups]) {
      for (const [key, schema] of group.methodSchemas) {
        expect(rpcMethodSchemas, `no contract map entry for ${key}`).toHaveProperty(key);
        expect(schema.params, `params schema drift for ${key}`).toBe(
          rpcMethodSchemas[key as keyof typeof rpcMethodSchemas].params,
        );
      }
    }
  });

  it("leaves exactly the browser-only and Stage-A1 unmounted sync methods out of the server's method map", () => {
    const served = new Set(SERVER_METHODS);
    const unserved = Object.keys(rpcMethodSchemas).filter((method) => !served.has(method));

    expect(unserved.sort()).toEqual([...BROWSER_ONLY, ...STAGE_A1_UNMOUNTED_SYNC].sort());
  });

  it("wires the project-level host components through the shared project config", () => {
    expect(projectRpcChannels).toContain(busFsWatchChannel);
    expect(busFsWatchChannel).toMatchObject({ name: "bus-fs-watch-channel", inject: ["project"], optional: false, channelNames: ["fs-watch"] });
    expect(projectRpcConfig).toEqual({
      skillsMarketplace: expect.objectContaining({
        getManifest: expect.any(Function),
        downloadZipBytes: expect.any(Function),
      }),
    });
  });
});

import { describe, expect, it } from "vitest";

const sorted = (names: string[]): string[] => [...names].sort();

describe("package entries", () => {
  it("root entry keeps the browser-safe value surface", async () => {
    const root = await import("../index.js");

    expect(Object.keys(root).sort()).toEqual(
      sorted([
        "AccessDeniedError",
        "BINARY_SAMPLE_SIZE",
        "ConflictError",
        "Context",
        "CUSTOM_PROVIDER_DEFAULTS",
        "DataFileCorruptedError",
        "DataValidationError",
        "FIBER_STATE",
        "FIBER_STATE_CODE",
        "FileWriteMutex",
        "ForbiddenKeyError",
        "IdbMemoryStore",
        "IdbSessionStore",
        "ManifestStaleError",
        "MigrationRequiredError",
        "ModelCatalog",
        "ModelNotConfiguredError",
        "NotFoundError",
        "OpfsFsPort",
        "ProjectManager",
        "Service",
        "UnknownEntryError",
        "ValidationError",
        "VersionConflictError",
        "assertInsideProject",
        "categorizePath",
        "createProjectRuntime",
        "createDataStore",
        "fiberStateName",
        "isBinaryBuffer",
        "isPathInside",
        "isProjectMetaPath",
        "openProject",
        "resolveProjectPath",
        "serverAccessPolicy",
        "settleWithin",
        "shouldSkipDirEntry",
        "symbols",
      ]),
    );
  });

  it("/errors entry exposes the root, project-config and data errors", async () => {
    const errors = await import("../errors.js");

    expect(Object.keys(errors).sort()).toEqual(
      sorted([
        "AccessDeniedError",
        "ConflictError",
        "DataFileCorruptedError",
        "DataValidationError",
        "ForbiddenKeyError",
        "ManifestStaleError",
        "MigrationRequiredError",
        "ModelNotConfiguredError",
        "NotFoundError",
        "ProjectConfigNotFoundError",
        "ProjectConfigParseError",
        "UnknownEntryError",
        "ValidationError",
        "VersionConflictError",
      ]),
    );
  });

  it("/host entry exposes the RPC registration surface", async () => {
    const host = await import("../host/index.js");

    expect(Object.keys(host).sort()).toEqual(["HostServiceKey", "createAgentHost"]);
    expect(host.HostServiceKey).toEqual({ rpcMethods: "spherse/rpc-methods", hub: "spherse/hub" });
    expect(typeof host.createAgentHost).toBe("function");
  });

  it("/node entry exposes the Node-only pieces", async () => {
    const node = await import("../node/index.js");

    expect(Object.keys(node).sort()).toEqual(
      sorted([
        "NodeFsPort",
        "SqliteMemoryStore",
        "SqliteSessionStore",
        "createNodeStorage",
        "createProject",
        "installMarketplaceProjectZip",
        "installSkillZip",
        "loadExternalPlugins",
        "runCommandPlugin",
      ]),
    );
  });

  it("exposes one error identity across the root, /errors and the data plugin", async () => {
    const [root, errors, data] = await Promise.all([
      import("../index.js"),
      import("../errors.js"),
      import("../plugins/data/index.js"),
    ]);

    expect(root.ValidationError).toBe(errors.ValidationError);
    expect(root.VersionConflictError).toBe(data.VersionConflictError);
    expect(errors.VersionConflictError).toBe(data.VersionConflictError);
  });
});

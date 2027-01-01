import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const sorted = (names: string[]): string[] => [...names].sort();

const ENTRY_MODULES = {
  ".": () => import("../index.js"),
  "/errors": () => import("../errors.js"),
  "/node": () => import("../node/index.js"),
  "/paths": () => import("../utils/paths.js"),
  "/trigger/validation": () => import("../plugins/trigger/validation.js"),
};

const exportedSubpaths = (): string[] => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    exports: Record<string, unknown>;
  };
  return Object.keys(pkg.exports)
    .filter((key) => key !== "./package.json")
    .map((key) => (key === "." ? key : key.slice(1)));
};

function entrySurface(entry: URL): { values: string[]; types: string[] } {
  const file = ts.createSourceFile(entry.pathname, readFileSync(entry, "utf8"), ts.ScriptTarget.ES2022, true);
  const values = new Set<string>();
  const types = new Set<string>();
  const add = (name: string, typeOnly: boolean): void => {
    (typeOnly ? types : values).add(name);
  };
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (!statement.exportClause || !ts.isNamedExports(statement.exportClause)) {
        throw new Error(`unsupported export form in ${entry.pathname}`);
      }
      for (const element of statement.exportClause.elements) {
        add((element.propertyName ?? element.name).text, statement.isTypeOnly || element.isTypeOnly);
      }
      continue;
    }
    const exported =
      ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) add(declaration.name.getText(file), false);
    } else if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {
      add(statement.name.text, true);
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      add(statement.name.text, false);
    } else {
      throw new Error(`unsupported exported statement in ${entry.pathname}`);
    }
  }
  return { values: sorted([...values]), types: sorted([...types]) };
}

describe("package entries", () => {
  it("snapshots exactly the runtime entries that package.json exports", () => {
    expect(sorted(Object.keys(ENTRY_MODULES))).toEqual(sorted(exportedSubpaths()));
    for (const load of Object.values(ENTRY_MODULES)) {
      expect(typeof load()).toBe("object");
    }
  });

  it("root entry keeps the browser-safe value surface", async () => {
    const root = await import("../index.js");

    expect(Object.keys(root).sort()).toEqual(
      sorted([
        "AccessDeniedError",
        "BINARY_SAMPLE_SIZE",
        "ConflictError",
        "CUSTOM_PROVIDER_DEFAULTS",
        "DataFileCorruptedError",
        "DataValidationError",
        "FLOATING_PANEL_LIMITS",
        "ForbiddenKeyError",
        "MAX_PROJECT_NAME_LENGTH",
        "ManifestStaleError",
        "MigrationRequiredError",
        "ModelCatalog",
        "ModelNotConfiguredError",
        "NotFoundError",
        "PROJECT_ZIP_LIMITS",
        "SKILL_ZIP_LIMITS",
        "SPHERSE_CLOUD_DEFAULT_MODEL",
        "SPHERSE_CLOUD_PROVIDER_ID",
        "StoreClosedError",
        "UnknownEntryError",
        "ValidationError",
        "VersionConflictError",
        "assertActive",
        "assertInsideProject",
        "createAgentHost",
        "createStoragePlugin",
        "exportProjectZip",
        "extractMarketplaceProjectArchive",
        "parseLocalProjectZip",
        "parseMarketplaceProjectZip",
        "sanitizeZipRootFolderName",
        "toProjectRelativePath",
        "categorizePath",
        "isBinaryBuffer",
        "isPathInside",
        "normalizeProjectName",
        "openProject",
        "resolveProjectPath",
        "serverAccessPolicy",
        "settleWithin",
        "shouldSkipDirEntry",
      ]),
    );
    expect(root.assertActive).toBe(await import("../utils/assert-active.js").then((module) => module.assertActive));
    expect(root.createAgentHost).toBe(await import("../host/create-agent-host.js").then((module) => module.createAgentHost));
  });

  it("root entry snapshot matches the names declared in index.ts", async () => {
    const root = await import("../index.js");

    expect(entrySurface(new URL("../index.ts", import.meta.url)).values).toEqual(Object.keys(root).sort());
  });

  it("root entry exports the types consumers import, and keeps the low-level state symbols out", () => {
    expect(entrySurface(new URL("../index.ts", import.meta.url)).types).toEqual(
      sorted([
        "AccessPolicy",
        "AgentConfigChangeKind",
        "AgentEvent",
        "AgentHost",
        "AgentMessage",
        "AssistantMessage",
        "Attachment",
        "CloudAuthStatus",
        "CloudProviderConfig",
        "CompactionMode",
        "CompactionRequest",
        "Component",
        "Context",
        "ContextBlock",
        "ContextProjector",
        "CustomProviderDef",
        "DataChangeEvent",
        "DataService",
        "DataStore",
        "Decision",
        "Events",
        "Fiber",
        "FiberStateName",
        "FsPort",
        "FsWatchEvent",
        "ImageCardDetails",
        "ImageCardResultDetails",
        "ImageContent",
        "ImageGenerationErrorCode",
        "ImageSearchCardDetails",
        "ImageSearchCardItem",
        "ImageSearchCardResultDetails",
        "Inject",
        "Logger",
        "ManageAgentDetails",
        "ManageTriggerDetails",
        "McpService",
        "McpTransportType",
        "MemoryEntry",
        "MemoryEntryPatch",
        "MemoryService",
        "MemoryStorePort",
        "Message",
        "ModelGroupSettings",
        "ModelSettings",
        "ModelsHandle",
        "MutateResult",
        "NamespaceToolSet",
        "OpenProjectHandle",
        "OpenProjectOptions",
        "OutlineResult",
        "PathCategory",
        "PluginLoadReport",
        "PluginLoadStage",
        "PreviewTransform",
        "Prioritized",
        "ProjectExportMode",
        "ProjectHandles",
        "ProjectRunConfig",
        "ProjectStorageOptions",
        "ProjectUpdatedPayload",
        "ProviderCatalog",
        "ProviderCatalogItem",
        "ProviderCredentials",
        "QueryResult",
        "ReadResult",
        "RenderCardDetails",
        "RenderCardResultDetails",
        "SafeZipArchive",
        "SamplingParams",
        "Service",
        "SessionChangePayload",
        "SessionComponentConfig",
        "SessionControlEvent",
        "SessionEvent",
        "SessionScope",
        "SessionStorePort",
        "TextContent",
        "ThinkingContent",
        "SessionsService",
        "SkippedPlugin",
        "StoragePlugin",
        "StreamDecorator",
        "SummarizeInput",
        "SummarizeOutcome",
        "ThinkingLevel",
        "TimePerceptionConfig",
        "ToolCall",
        "ToolCallView",
        "ToolResultMessage",
        "ToolResultView",
        "ToolVeto",
        "ToolVetoNext",
        "TriggerEventPayload",
        "TriggerService",
        "TurnContextUsage",
        "TurnEnd",
        "TurnEventAppender",
        "TurnMessageEntry",
        "TurnStart",
        "UserMessage",
        "WriteResult",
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
        "StoreClosedError",
        "UnknownEntryError",
        "ValidationError",
        "VersionConflictError",
      ]),
    );
  });


  it("/node entry exposes the Node-only pieces", async () => {
    const node = await import("../node/index.js");

    expect(Object.keys(node).sort()).toEqual(
      sorted([
        "createProject",
        "installMarketplaceProjectZip",
        "installMarketplaceProjectZipBytes",
        "isPathInside",
        "resolveOsPath",
      ]),
    );
    expect(node.isPathInside("/tmp/proj", "/tmp/proj/a/b.txt")).toBe(true);
    expect(node.isPathInside("/tmp/proj", "/tmp/proj-bak/a.txt")).toBe(false);
    expect(node.resolveOsPath("/tmp/proj", "a/b.txt")).toBe("/tmp/proj/a/b.txt");
  });

  it("/paths entry exposes the POSIX path functions", async () => {
    const paths = await import("../utils/paths.js");

    expect(Object.keys(paths).sort()).toEqual(
      sorted([
        "basename",
        "default",
        "delimiter",
        "dirname",
        "extname",
        "isAbsolute",
        "join",
        "normalize",
        "posix",
        "relative",
        "resolve",
        "sep",
        "toNamespacedPath",
        "win32",
      ]),
    );
  });

  it("/trigger/validation entry exposes cron and event-name validation", async () => {
    const validation = await import("../plugins/trigger/validation.js");

    expect(Object.keys(validation).sort()).toEqual(
      sorted(["RESERVED_EVENT_PREFIX", "isReservedEventName", "isValidCron", "requiresTargetSession"]),
    );
  });

  it("exposes one error identity across the root, /errors, @spherse/storage and the data plugin", async () => {
    const [root, errors, data, storage] = await Promise.all([
      import("../index.js"),
      import("../errors.js"),
      import("../plugins/data/index.js"),
      import("@spherse/storage"),
    ]);

    expect(root.ValidationError).toBe(errors.ValidationError);
    expect(root.ConflictError).toBe(storage.ConflictError);
    expect(errors.ConflictError).toBe(storage.ConflictError);
    expect(root.VersionConflictError).toBe(data.VersionConflictError);
    expect(errors.VersionConflictError).toBe(data.VersionConflictError);
  });
});

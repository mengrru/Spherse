import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const sorted = (names: readonly string[]): string[] => [...names].sort();

interface EntrySnapshot {
  load(): Promise<object>;
  source: URL;
  values: readonly string[];
  types: readonly string[];
}

const ENTRIES: Record<string, EntrySnapshot> = {
  ".": {
    load: () => import("../index.js"),
    source: new URL("../index.ts", import.meta.url),
    values: ["RpcCallError", "RpcClient", "TypedRpcClient", "classifyChatErrorMessage", "createTypedRpcClient"],
    types: ["RpcCloseInfo", "RpcCloseReason", "RpcEventHandler", "RpcMethodMap", "RpcTransport", "SubscribeOptions"],
  },
  "/testing": {
    load: () => import("../testing.js"),
    source: new URL("../testing.ts", import.meta.url),
    values: ["mountGroup"],
    types: ["MountedGroup", "MountGroupOptions"],
  },
  "/methods": {
    load: () => import("../methods/index.js"),
    source: new URL("../methods/index.ts", import.meta.url),
    values: [
      "agentsGroup",
      "chatGroup",
      "connectionGroup",
      "contentGroup",
      "dataGroup",
      "debugGroup",
      "marketplaceGroup",
      "mcpGroup",
      "memoryGroup",
      "sessionsGroup",
      "settingsGlobalGroup",
      "settingsProjectGroup",
      "skillsGroup",
      "skillsMarketplaceGroup",
      "skillsMarketplaceInstallGroup",
      "syncAppGroup",
      "syncProjectGroup",
      "triggersGroup",
    ],
    types: [
      "ConnectionGroupConfig",
      "MarketplaceGroupConfig",
      "MarketplaceProjectInstallInput",
      "SettingsGlobalGroupConfig",
      "SkillsMarketplaceGroupConfig",
      "SkillsMarketplaceInstallGroupConfig",
      "SyncAppGroupConfig",
      "SyncAppPort",
      "SyncProjectGroupConfig",
      "SyncProjectPort",
    ],
  },
  "/host": {
    load: () => import("../host/index.js"),
    source: new URL("../host/index.ts", import.meta.url),
    values: ["API_VERSION", "RpcAppError", "RpcConnectionHandler", "RpcDispatcher", "SERVER_VERSION"],
    types: [
      "ProjectMethodIndex",
      "RpcConnectionState",
      "RpcDispatcherOptions",
      "RpcHandlerEntry",
      "RpcLogger",
      "RpcProjectInfo",
      "RpcSocket",
    ],
  },
  "/chat": {
    load: () => import("../chat/index.js"),
    source: new URL("../chat/index.ts", import.meta.url),
    values: ["ChatSessionHub"],
    types: [],
  },
  "/registry": {
    load: () => import("../registry/index.js"),
    source: new URL("../registry/index.ts", import.meta.url),
    values: [
      "assertDisjointMethodNames",
      "attachAppRpc",
      "attachProjectRpc",
      "closeProject",
      "createRpcBusSource",
      "defineAppGroup",
      "defineChannel",
      "defineProjectGroup",
      "projectMethodIndex",
    ],
    types: [
      "AnyRpcChannel",
      "AnyRpcGroup",
      "AppGroupConfig",
      "ChannelConfig",
      "ChatStarter",
      "ProjectChatHub",
      "ProjectGroupConfig",
      "ProjectMethodIndex",
      "RpcBusEvent",
      "RpcBusSource",
      "RpcChannel",
      "RpcGroup",
      "RpcHandlerEntry",
      "RpcRegistry",
    ],
  },
  "/bus": {
    load: () => import("../bus/index.js"),
    source: new URL("../bus/index.ts", import.meta.url),
    values: ["busAgentSessionChannels", "busFsWatchChannel", "busSyncChannel", "busTriggerChannel"],
    types: ["SyncBusChannelConfig", "SyncBusSource"],
  },
  "/model-settings": {
    load: () => import("../model-settings/index.js"),
    source: new URL("../model-settings/index.ts", import.meta.url),
    values: ["applyModelSettings", "createModelSettingsPort", "createModelSettingsStore", "createRunConfigFanout", "normalizeSettings"],
    types: ["ModelSettingsStore", "RunConfigChange", "RunConfigFanout"],
  },
  "/marketplace": {
    load: () => import("../marketplace/index.js"),
    source: new URL("../marketplace/index.ts", import.meta.url),
    values: [
      "DEFAULT_PROJECT_MARKETPLACE_MANIFEST_URL",
      "DEFAULT_PROMPT_MARKETPLACE_BASE_URL",
      "DEFAULT_SKILL_MARKETPLACE_MANIFEST_URL",
      "OSS_BUCKET_BASE_URL",
      "createProjectMarketplaceClient",
      "createPromptMarketplaceClient",
      "createSkillMarketplaceClient",
      "promptFallbackChain",
    ],
    types: [
      "MarketplaceClient",
      "MarketplaceClientOptions",
      "MarketplaceFetch",
      "MarketplaceFetchInit",
      "MarketplaceZipEntry",
      "PromptMarketplaceClient",
      "PromptMarketplaceClientOptions",
    ],
  },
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
  it("snapshots exactly the entries that package.json exports", () => {
    expect(sorted(Object.keys(ENTRIES))).toEqual(sorted(exportedSubpaths()));
  });

  it.each(Object.entries(ENTRIES))(
    "%s: runtime exports match the snapshot and the names declared in the entry file",
    async (_subpath, entry) => {
      const module = await entry.load();

      expect(Object.keys(module).sort()).toEqual(sorted(entry.values));
      expect(entrySurface(entry.source).values).toEqual(sorted(entry.values));
    },
  );

  it.each(Object.entries(ENTRIES))("%s: type exports match the snapshot", (_subpath, entry) => {
    expect(entrySurface(entry.source).types).toEqual(sorted(entry.types));
  });
});

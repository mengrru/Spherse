import { describe, expect, it } from "vitest";
import { parseContract, rpcMethodSchemas } from "@spherse/contracts";
import { agentsGroup } from "../methods/agents-group.js";
import { chatGroup } from "../methods/chat-group.js";
import { connectionGroup } from "../methods/connection-group.js";
import { contentGroup } from "../methods/content-group.js";
import { dataGroup } from "../methods/data-group.js";
import { debugGroup } from "../methods/debug-group.js";
import { marketplaceGroup } from "../methods/marketplace-group.js";
import { mcpGroup } from "../methods/mcp-group.js";
import { memoryGroup } from "../methods/memory-group.js";
import { sessionsGroup } from "../methods/sessions-group.js";
import { settingsGlobalGroup } from "../methods/settings-global-group.js";
import { settingsProjectGroup } from "../methods/settings-project-group.js";
import { skillsGroup } from "../methods/skills-group.js";
import { skillsMarketplaceGroup } from "../methods/skills-marketplace-group.js";
import { skillsMarketplaceInstallGroup } from "../methods/skills-marketplace-install-group.js";
import { syncAppGroup } from "../methods/sync-app-group.js";
import { syncProjectGroup } from "../methods/sync-project-group.js";
import { triggersGroup } from "../methods/triggers-group.js";
import { RESULT_SAMPLES } from "./method-result-samples.js";

const BASE_GROUPS = [
  sessionsGroup,
  agentsGroup,
  mcpGroup,
  memoryGroup,
  triggersGroup,
  contentGroup,
  dataGroup,
  settingsProjectGroup,
  debugGroup,
  skillsGroup,
  skillsMarketplaceInstallGroup,
  chatGroup,
  connectionGroup,
  settingsGlobalGroup,
  skillsMarketplaceGroup,
  marketplaceGroup,
  syncProjectGroup,
  syncAppGroup,
];

const SERVER_ONLY = [
  "skills.install",
  "images.export",
];

const BROWSER_ONLY = [
  "attachments.upload",
  "content.upload",
  "browser.createProject",
  "browser.importProject",
  "browser.removeProject",
  "browser.deleteProject",
];

const contractParams = rpcMethodSchemas as Record<string, { params: unknown }>;

function baseMethods(): Set<string> {
  return new Set(BASE_GROUPS.flatMap((group) => [...group.methodSchemas.keys()]));
}

describe("rpc method schema map", () => {
  it("keeps every base group's params schema identical to the contract map", () => {
    for (const group of BASE_GROUPS) {
      for (const [name, schema] of group.methodSchemas) {
        expect(contractParams[name], `no contract map entry for ${name}`).toBeDefined();
        expect(schema.params, `params schema drift for ${name}`).toBe(contractParams[name].params);
      }
    }
  });

  it("partitions into 97 base, 2 server-only and 6 browser-only methods with no key left over", () => {
    const base = baseMethods();
    const owners = [base, new Set(SERVER_ONLY), new Set(BROWSER_ONLY)];

    expect([base.size, SERVER_ONLY.length, BROWSER_ONLY.length]).toEqual([97, 2, 6]);

    for (const method of Object.keys(rpcMethodSchemas)) {
      expect(
        owners.filter((owner) => owner.has(method)),
        `${method} must belong to exactly one of the base groups, the server-only list or the browser-only list`,
      ).toHaveLength(1);
    }
    expect(Object.keys(rpcMethodSchemas)).toHaveLength(105);
  });
});

describe("rpc method schema map: results", () => {
  it("has representative implementation results for every mapped method and nothing else", () => {
    expect(Object.keys(RESULT_SAMPLES).sort()).toEqual(Object.keys(rpcMethodSchemas).sort());
    for (const [method, samples] of Object.entries(RESULT_SAMPLES)) {
      expect(samples.length, `no result sample for ${method}`).toBeGreaterThan(0);
    }
  });

  it("every method's result schema parses the representative implementation results", () => {
    const failures: string[] = [];
    for (const [method, samples] of Object.entries(RESULT_SAMPLES)) {
      const { result } = rpcMethodSchemas[method as keyof typeof rpcMethodSchemas];
      samples.forEach((sample, index) => {
        try {
          parseContract(result, sample);
        } catch (err) {
          failures.push(`${method}[${index}]: ${(err as Error).message}`);
        }
      });
    }
    expect(failures).toEqual([]);
  });

  it("still rejects a result that does not match the declared shape", () => {
    const { result } = rpcMethodSchemas["sessions.rename"];
    expect(() => parseContract(result, { ok: true })).toThrow(/Invalid payload/);
    expect(() => parseContract(rpcMethodSchemas["agents.getTheme"].result, { theme: "body{}" })).toThrow(
      /Invalid payload/,
    );
  });
});

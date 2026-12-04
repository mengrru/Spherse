import { describe, expect, it } from "vitest";
import { parseContract, rpcMethodSchemas } from "@spherse/contracts";
import { agentsGroup } from "../methods/agents-group.js";
import { chatGroup } from "../methods/chat-group.js";
import { connectionGroup } from "../methods/connection-group.js";
import { contentGroup } from "../methods/content-group.js";
import { dataGroup } from "../methods/data-group.js";
import { debugGroup } from "../methods/debug-group.js";
import { memoryGroup } from "../methods/memory-group.js";
import { buildBaseMethodRegistry } from "../methods/registry.js";
import { sessionsGroup } from "../methods/sessions-group.js";
import { settingsGlobalGroup } from "../methods/settings-global-group.js";
import { settingsProjectGroup } from "../methods/settings-project-group.js";
import { skillsGroup } from "../methods/skills-group.js";
import { skillsMarketplaceGroup } from "../methods/skills-marketplace-group.js";
import { triggersGroup } from "../methods/triggers-group.js";
import { RESULT_SAMPLES } from "./method-result-samples.js";

const BASE_GROUPS = [
  sessionsGroup,
  agentsGroup,
  memoryGroup,
  triggersGroup,
  contentGroup,
  dataGroup,
  settingsProjectGroup,
  debugGroup,
  skillsGroup,
  chatGroup,
  connectionGroup,
  settingsGlobalGroup,
  skillsMarketplaceGroup,
];

const SERVER_ONLY = [
  "skills.install",
  "skills.installMarketplace",
  "marketplace.projects",
  "marketplace.installProject",
  "marketplace.prompts",
];

const BROWSER_ONLY = [
  "attachments.upload",
  "attachments.delete",
  "browser.createProject",
  "browser.removeProject",
];

const contractParams = rpcMethodSchemas as Record<string, { params: unknown }>;

function baseMethods(): Set<string> {
  return new Set(BASE_GROUPS.flatMap((group) => [...group.methodSchemas.keys()]));
}

describe("rpc method schema map", () => {
  it("base registry params match the contract map (deep equality per method)", () => {
    const base = buildBaseMethodRegistry();
    const baseKeys = [...base.keys()];
    expect(baseKeys.length).toBeGreaterThan(50);
    for (const key of baseKeys) {
      const entry = base.get(key)!;
      const mapped = contractParams[key];
      expect(mapped, `missing map entry for ${key}`).toBeDefined();
      expect(entry.params, `params schema drift for ${key}`).toEqual(mapped.params);
    }
  });

  it("keeps every base group's params schema identical to the contract map", () => {
    for (const group of BASE_GROUPS) {
      for (const [name, schema] of group.methodSchemas) {
        expect(contractParams[name], `no contract map entry for ${name}`).toBeDefined();
        expect(schema.params, `params schema drift for ${name}`).toEqual(contractParams[name].params);
      }
    }
  });

  it("partitions into 74 base, 5 server-only and 4 browser-only methods with no key left over", () => {
    const base = baseMethods();
    const owners = [base, new Set(SERVER_ONLY), new Set(BROWSER_ONLY)];

    expect([base.size, SERVER_ONLY.length, BROWSER_ONLY.length]).toEqual([74, 5, 4]);

    for (const method of Object.keys(rpcMethodSchemas)) {
      expect(
        owners.filter((owner) => owner.has(method)),
        `${method} must belong to exactly one of the base groups, the server-only list or the browser-only list`,
      ).toHaveLength(1);
    }
    expect(Object.keys(rpcMethodSchemas)).toHaveLength(83);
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

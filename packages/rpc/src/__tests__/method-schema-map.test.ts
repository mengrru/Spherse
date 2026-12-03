import { describe, expect, it } from "vitest";
import { buildBaseMethodRegistry } from "../methods/registry.js";
import { parseContract, rpcMethodSchemas } from "@spherse/contracts";
import { RESULT_SAMPLES } from "./method-result-samples.js";

describe("rpc method schema map", () => {
  it("base registry params match the contract map (deep equality per method)", () => {
    const base = buildBaseMethodRegistry();
    const baseKeys = [...base.keys()];
    expect(baseKeys.length).toBeGreaterThan(50);
    for (const key of baseKeys) {
      const entry = base.get(key)!;
      const mapped = (rpcMethodSchemas as Record<string, { params: unknown; result: unknown }>)[key];
      expect(mapped, `missing map entry for ${key}`).toBeDefined();
      expect(entry.params, `params schema drift for ${key}`).toEqual(mapped.params);
    }
  });

  it("map has no keys outside the union of known registries", () => {
    const base = new Set(buildBaseMethodRegistry().keys());
    const serverOnly = new Set([
      "skills.create",
      "skills.list",
      "skills.listMarketplace",
      "skills.install",
      "skills.installMarketplace",
      "marketplace.projects",
      "marketplace.installProject",
      "marketplace.prompts",
    ]);
    const browserOnly = new Set([
      "attachments.upload",
      "attachments.delete",
      "browser.createProject",
      "browser.removeProject",
    ]);
    const known = new Set([...base, ...serverOnly, ...browserOnly]);
    for (const key of Object.keys(rpcMethodSchemas)) {
      expect(known.has(key), `map has stale key ${key}`).toBe(true);
    }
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

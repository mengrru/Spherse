import { describe, expect, it, vi } from "vitest";
import {
  collectContributions,
  EMPTY_CONTRIBUTIONS,
  EMPTY_TURN_HOOKS,
} from "../../../services/session/contributions.js";
import type { SessionAssemblyScope } from "../../../services/session/contributions.js";

const scope: SessionAssemblyScope = {
  agentId: "a",
  sessionId: "s",
  profile: { id: "a", name: "A", slug: "a", systemPrompt: "", filePath: "" },
  approval: undefined,
  ask: { ask: vi.fn() },
};

describe("contributions seam", () => {
  it("collects nothing before plugins contribute through events", async () => {
    const contributions = await collectContributions(scope);

    expect(contributions).toBe(EMPTY_CONTRIBUTIONS);
    expect(contributions.tools).toEqual([]);
    expect(contributions.featureTools).toEqual([]);
    expect(contributions.blocks).toEqual([]);
    expect(contributions.attachmentProcessors).toEqual([]);
    expect(contributions.streamDecorators).toEqual([]);
    expect(contributions.contextProjectors).toEqual([]);
    expect(contributions.previewTransforms).toEqual([]);
    expect(Object.isFrozen(contributions)).toBe(true);
  });

  it("ships no turn hooks and no reload hook", () => {
    expect(EMPTY_TURN_HOOKS.beforeTurn).toBeUndefined();
    expect(EMPTY_TURN_HOOKS.afterTurn).toBeUndefined();
    expect(EMPTY_TURN_HOOKS.onReload).toBeUndefined();
    expect(Object.isFrozen(EMPTY_TURN_HOOKS)).toBe(true);
  });
});

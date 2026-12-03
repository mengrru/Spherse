import type { TriggerEntry } from "../../../types.js";
import { triggerPlugin } from "../../../plugins/trigger/index.js";
import type { TriggerService } from "../../../plugins/trigger/trigger-service.js";
import { openHarness, type Harness } from "../../host/plugins-helpers.js";
import { createTestAgent } from "../../host/sessions-helpers.js";

export const FIRST_AGENT_PROFILE = `---
name: First Agent
model: gemini-2.5-pro
tools:
  - read_file
---

First agent for testing.`;

export const SECOND_AGENT_PROFILE = `---
name: Second Agent
model: gemini-2.5-pro
tools:
  - read_file
---

Second agent for testing.`;

export interface TriggerHarness extends Harness {
  readonly triggers: TriggerService;
  readonly otherAgentId: string;
}

export async function openTriggerHarness(profile: string = FIRST_AGENT_PROFILE): Promise<TriggerHarness> {
  const harness = await openHarness({ plugins: [triggerPlugin], profile });
  const other = await createTestAgent(harness.opened, SECOND_AGENT_PROFILE);
  const triggers = harness.opened.handle.ctx.get("triggers");
  if (!triggers) throw new Error("triggers service missing");
  return Object.assign(harness, { triggers, otherAgentId: other.id });
}

export function makeTimeEntry(overrides?: Partial<TriggerEntry>): TriggerEntry {
  return {
    id: crypto.randomUUID(),
    enabled: true,
    type: "time",
    cron: "0 9 * * *",
    mode: "new_session",
    message: "{{date}} {{weekday}}",
    notify: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

export function makeEventEntry(overrides?: Partial<TriggerEntry>): TriggerEntry {
  return {
    id: crypto.randomUUID(),
    enabled: true,
    type: "event",
    eventName: "test-event",
    mode: "new_session",
    message: "Event fired: {{payload}}",
    notify: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

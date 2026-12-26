import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentHost } from "../../../host/create-agent-host.js";
import { openProject } from "../../../host/open-project.js";
import { triggerPlugin } from "../../../plugins/trigger/index.js";
import {
  closeProject,
  createTempProject,
  makeStorage,
  writeFile,
  type OpenedProject,
} from "../../helpers.js";
import { RUN_CONFIG } from "../../host/plugins-helpers.js";
import { createTestAgent, rawService } from "../../host/sessions-helpers.js";
import { FIRST_AGENT_PROFILE, makeEventEntry } from "./trigger-harness.js";

let opened: OpenedProject | undefined;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (opened) {
    await closeProject(opened);
    opened = undefined;
  }
});

describe("TriggerService dynamic host locale", () => {
  it("resolves {{weekday}} dynamically from createAgentHost getLocale", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 5, 8, 12, 0, 0));

    let currentLocale = "en-US";
    const root = await createTempProject();
    const host = await createAgentHost({ getLocale: () => currentLocale });
    await writeFile(root, ".spherse/project.yaml", "id: locale-1\nname: Locale\ncreated: 1\n");
    const handle = await openProject(host.ctx, {
      projectRoot: root,
      runConfig: RUN_CONFIG,
      storage: makeStorage(root),
      plugins: [triggerPlugin],
    });
    opened = { root, host, handle };

    const agent = await createTestAgent(opened, FIRST_AGENT_PROFILE);
    const sessions = rawService(handle.sessions);
    vi.spyOn(sessions, "createSession").mockResolvedValue("fake-session");
    const sendSpy = vi.spyOn(sessions, "sendMessage").mockResolvedValue(undefined);

    const triggers = handle.ctx.get("triggers");
    if (!triggers) throw new Error("triggers service missing");

    await triggers.create(
      agent.id,
      makeEventEntry({
        id: "t1",
        name: "Daily",
        eventName: "ping",
        message: "Today is {{weekday}}",
      }),
    );

    await triggers.runNow(agent.id, "t1");
    await vi.waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(1);
    });
    currentLocale = "zh-CN";
    await triggers.runNow(agent.id, "t1");
    await vi.waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(2);
    });

    expect(sendSpy.mock.calls[0][1]).toBe("Today is Monday");
    expect(sendSpy.mock.calls[1][1]).toBe("Today is 星期一");
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { interactionPlugin } from "../../../plugins/interaction/index.js";
import { runCommandPlugin } from "../../../node/run-command-plugin.js";
import { closeProject, openTempProject, type OpenedProject } from "../../helpers.js";
import { assistantMessage, toolCallMessage } from "../../host/sessions-helpers.js";
import { openHarness, texts, toolNames, type Harness } from "../../host/plugins-helpers.js";
import { answered, collectTools, fakeScope, toolByName } from "../helpers.js";

const PROFILE = `---
name: Asker
tools:
  - ask_user
---

You ask.`;

const PROFILE_WITH_RUN_COMMAND = `---
name: Asker
tools:
  - ask_user
  - run_command
---

You ask.`;

describe("interactionPlugin", () => {
  let opened: OpenedProject | undefined;
  let harness: Harness | undefined;

  afterEach(async () => {
    if (opened) await closeProject(opened);
    opened = undefined;
    await harness?.close();
    harness = undefined;
  });

  it("contributes only ask_user through agent/tools, as a sequential tool", async () => {
    opened = await openTempProject({ existing: true, plugins: [interactionPlugin] });
    const profile = await opened.handle.agents.create("asker", PROFILE);
    const tools = await collectTools(opened.handle, fakeScope(profile));
    const sessionId = await opened.handle.sessions.createSession(profile.id);

    expect(tools.map((tool) => tool.name)).toEqual(["ask_user"]);
    expect(tools[0].executionMode).toBe("sequential");
    expect(toolNames(opened.handle.sessions.getTurnContext(sessionId).tools)).toEqual(["ask_user"]);
  });

  it("routes the question through scope.ask", async () => {
    opened = await openTempProject({ existing: true, plugins: [interactionPlugin] });
    const profile = await opened.handle.agents.create("asker", PROFILE);
    const ask = answered("use option B");
    const tool = toolByName(await collectTools(opened.handle, fakeScope(profile, { ask })), "ask_user");

    const result = await tool.execute("tc-1", { question: "Which option?", options: ["a", "b"] }, undefined);

    expect(ask.ask).toHaveBeenCalledTimes(1);
    expect(ask.ask.mock.calls[0][0]).toMatchObject({ toolCallId: "tc-1", toolName: "ask_user" });
    expect(ask.ask.mock.calls[0][1]).toBe(600_000);
    expect(texts(result.content)).toBe("User's answer:\nuse option B");
  });

  it("waits for the user's answer through the session question gate in an assembled session", async () => {
    harness = await openHarness({ plugins: [interactionPlugin], profile: PROFILE });
    const h = harness;
    h.stubs.scripted([
      toolCallMessage([{ id: "tc-1", name: "ask_user", arguments: { question: "Which option?" } }]),
      assistantMessage("done"),
    ]);
    const sessionId = await h.sessions().createSession(h.agentId);
    const questions: unknown[] = [];

    await h.sessions().sendMessage(sessionId, "hi", [], (event) => {
      if (event.type === "control_request" && (event as { kind: string }).kind === "question") {
        questions.push(event);
        h.sessions().resolveControlRequest(sessionId, (event as { requestId: string }).requestId, { answer: "a", timedOut: false });
      }
    });

    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ toolCallId: "tc-1", toolName: "ask_user" });
    const answer = (await h.sessions().getSessionHistory(h.agentId, sessionId))
      .find((message) => (message as { role?: string }).role === "toolResult") as { content: unknown };
    expect(texts(answer.content)).toBe("User's answer:\na");
  });

  it("keeps run_command out of the shared layer: whitelisting it without the Node plugin mounts nothing", async () => {
    opened = await openTempProject({ existing: true, plugins: [interactionPlugin] });
    const profile = await opened.handle.agents.create("asker", PROFILE_WITH_RUN_COMMAND);

    const tools = await collectTools(opened.handle, fakeScope(profile));
    const sessionId = await opened.handle.sessions.createSession(profile.id);

    expect(tools.map((tool) => tool.name)).toEqual(["ask_user"]);
    expect(toolNames(opened.handle.sessions.getTurnContext(sessionId).tools)).toEqual(["ask_user"]);
    expect(runCommandPlugin.name).toBe("run-command");
  });
});

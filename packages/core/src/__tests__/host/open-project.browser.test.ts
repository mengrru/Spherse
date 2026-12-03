import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIBER_STATE_CODE } from "../../cordis.js";
import { createAgentHost, type AgentHost } from "../../host/create-agent-host.js";
import { openProject, type OpenProjectHandle } from "../../host/open-project.js";
import { SessionsService } from "../../services/sessions/sessions-service.js";
import { installBrowserPolyfills } from "./browser-polyfills.js";
import { createBrowserStorage, type BrowserStorage } from "./browser-storage.js";

installBrowserPolyfills();

const PROFILE = `---
name: Browser Agent
tools:
  - read_file
---

Browser agent.`;

describe("openProject (browser mode)", () => {
  let host: AgentHost;
  let handle: OpenProjectHandle | undefined;
  let browser: BrowserStorage | undefined;

  beforeEach(async () => {
    host = await createAgentHost();
  });

  afterEach(async () => {
    await handle?.fiber.dispose();
    await host.dispose();
    await browser?.destroy();
  });

  const open = async (): Promise<OpenProjectHandle> => {
    const rootName = `open-project-smoke-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    browser = await createBrowserStorage(rootName);
    await browser.storage.fsPort.writeFile(".spherse/project.yaml", "id: browser-1\nname: Browser\ncreated: 1\n");
    handle = await openProject(host.ctx, { projectRoot: `/${rootName}`, storage: browser.storage });
    return handle;
  };

  it("opens a project on OPFS + IndexedDB, creates an agent and a session with an empty event log", async () => {
    const project = await open();

    expect(project.fiber.state).toBe(FIBER_STATE_CODE.ACTIVE);
    expect(project.sessions).toBeInstanceOf(SessionsService);
    expect(project.project.projectId).toBe("browser-1");
    expect(await project.project.readIndex()).toBe("");

    const agent = await project.agents.create("browser-agent", PROFILE);
    void project.agents.get(agent.id)!.sessions;
    await browser!.ready();

    const sessionId = await project.sessions.createSession(agent.id, undefined, "Browser smoke");

    expect(project.sessions.getSession(agent.id, sessionId)).toMatchObject({
      id: sessionId,
      agentId: agent.id,
      status: "active",
      source: "manual",
      title: "Browser smoke",
    });
    expect(project.sessions.readSessionEventsAfter(agent.id, sessionId, -1, 10)).toEqual([]);
    expect(project.sessions.getSessionLastSeq(agent.id, sessionId)).toBe(-1);
    expect(project.sessions.getSessionStatus(agent.id, sessionId).messageCount).toBe(0);
    expect(project.sessions.hasActiveSession(sessionId)).toBe(true);
    expect(project.sessions.listProjectSessions(5).sessions.map((session) => session.id)).toEqual([sessionId]);
    expect(await browser!.storage.fsPort.readFile(`.spherse/agents/${agent.slug}/profile.md`)).toContain("name: Browser Agent");
  });

  it("restores a released browser session from IndexedDB", async () => {
    const project = await open();
    await browser!.storage.fsPort.writeFile("AGENTS.md", "# Browser project");
    const agent = await project.agents.create("browser-agent", PROFILE);
    void project.agents.get(agent.id)!.sessions;
    await browser!.ready();
    const sessionId = await project.sessions.createSession(agent.id);

    expect(project.sessions.releaseSession(sessionId)).toBe(true);
    await project.sessions.restoreSession(agent.id, sessionId);

    expect(project.sessions.hasActiveSession(sessionId)).toBe(true);
    expect(project.sessions.getTurnContext(sessionId)).toMatchObject({ sessionId });
    expect(project.sessions.getTurnContext(sessionId).systemPrompt).toContain("# Browser project");
    expect(await project.sessions.restoreSession(agent.id, sessionId)).toBe(sessionId);
  });

  it("disposes the browser project cleanly with a live session", async () => {
    const project = await open();
    const agent = await project.agents.create("browser-agent", PROFILE);
    void project.agents.get(agent.id)!.sessions;
    await browser!.ready();
    await project.sessions.createSession(agent.id);

    await project.fiber.dispose();

    expect(project.fiber.state).toBe(FIBER_STATE_CODE.DISPOSED);
    handle = undefined;
  });
});

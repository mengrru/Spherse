import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Component, Context as Ctx } from "../../cordis.js";
import { createAgentHost } from "../../host/create-agent-host.js";
import { openProject } from "../../host/open-project.js";
import type { SessionScope } from "../../services/session/events.js";
import { cleanupDir, createTempProject, makeStorage, writeFile, type OpenedProject } from "../helpers.js";
import { assistantMessage, createTestAgent, stubModels, toolCallMessage, type ModelStubs } from "./sessions-helpers.js";
import { fakeTool, pluginOf, RUN_CONFIG } from "./plugins-helpers.js";

const SESSION_EVENTS = [
  "agent/tools",
  "agent/feature-tools",
  "agent/context-blocks",
  "agent/attachment-processors",
  "agent/stream-decorators",
  "agent/context-projectors",
  "agent/preview-transforms",
  "agent/turn/before",
  "agent/turn/after",
  "agent/reload",
  "agent/tool/before",
  "agent/tool/after",
  "session/event",
  "session/closed",
] as const;

type SessionEventName = (typeof SESSION_EVENTS)[number];
type Side = "a" | "b";

const SIDES: readonly Side[] = ["a", "b"];
const DONE = assistantMessage("done");
const toolOf = (side: Side): string => `tool_${side}`;
const profileOf = (side: Side): string =>
  `---\nname: Probe ${side}\ntools:\n  - ${toolOf(side)}\n---\n\nProbe agent ${side}.`;

interface Arrival {
  readonly listener: Side;
  readonly event: SessionEventName;
  readonly sessionId: string;
}

interface Project {
  readonly side: Side;
  readonly opened: OpenedProject;
  readonly agentId: string;
  readonly sessionId: string;
}

interface TwoProjects {
  readonly stubs: ModelStubs;
  readonly projects: Record<Side, Project>;
  readonly arrivals: Arrival[];
  close(): Promise<void>;
}

function probe(side: Side, arrivals: Arrival[]): Component {
  const note = (event: SessionEventName) => (scope: SessionScope): void => {
    arrivals.push({ listener: side, event, sessionId: scope.sessionId });
  };
  return pluginOf(`probe-${side}`, (ctx: Ctx) => {
    ctx.on("agent/tools", (scope, tools) => {
      note("agent/tools")(scope);
      tools.push(fakeTool(toolOf(side)));
    });
    ctx.on("agent/feature-tools", note("agent/feature-tools"));
    ctx.on("agent/context-blocks", note("agent/context-blocks"));
    ctx.on("agent/attachment-processors", note("agent/attachment-processors"));
    ctx.on("agent/stream-decorators", note("agent/stream-decorators"));
    ctx.on("agent/context-projectors", note("agent/context-projectors"));
    ctx.on("agent/preview-transforms", note("agent/preview-transforms"));
    ctx.on("agent/turn/before", note("agent/turn/before"));
    ctx.on("agent/turn/after", note("agent/turn/after"));
    ctx.on("agent/reload", note("agent/reload"));
    ctx.on("agent/tool/before", async (scope, _call, next) => {
      note("agent/tool/before")(scope);
      return next();
    });
    ctx.on("agent/tool/after", note("agent/tool/after"));
    ctx.on("session/event", note("session/event"));
    ctx.on("session/closed", note("session/closed"));
  });
}

async function openTwoProjects(): Promise<TwoProjects> {
  const host = await createAgentHost();
  const arrivals: Arrival[] = [];
  const roots: string[] = [];
  const opened: Partial<Record<Side, OpenedProject>> = {};
  let stubs: ModelStubs | undefined;
  const close = async (): Promise<void> => {
    stubs?.restore();
    for (const side of SIDES) {
      await opened[side]?.handle.fiber.dispose().catch(() => undefined);
    }
    for (const root of roots) await cleanupDir(root);
    await host.dispose();
  };
  try {
    for (const side of SIDES) {
      const root = await createTempProject();
      roots.push(root);
      await writeFile(root, ".spherse/project.yaml", `id: isolation-${side}\nname: Isolation ${side}\ncreated: 1\n`);
      const handle = await openProject(host.ctx, {
        projectRoot: root,
        runConfig: RUN_CONFIG,
        storage: makeStorage(root),
        plugins: [probe(side, arrivals)],
      });
      opened[side] = { root, host, handle };
    }
    stubs = stubModels(opened.a!);
    const agentIds = new Map<Side, string>();
    for (const side of SIDES) {
      agentIds.set(side, (await createTestAgent(opened[side]!, profileOf(side))).id);
    }
    const projects = {} as Record<Side, Project>;
    for (const side of SIDES) {
      const project = opened[side]!;
      const agentId = agentIds.get(side)!;
      projects[side] = {
        side,
        opened: project,
        agentId,
        sessionId: await project.handle.sessions.createSession(agentId),
      };
    }
    return { stubs, projects, arrivals, close };
  } catch (err) {
    await close();
    throw err;
  }
}

async function runLifecycle(two: TwoProjects): Promise<void> {
  const { stubs, projects } = two;
  const each = async (run: (project: Project) => Promise<void>): Promise<void> => {
    for (const side of SIDES) await run(projects[side]);
  };

  await each(async (project) => {
    stubs.scripted([toolCallMessage([{ id: "tc-1", name: toolOf(project.side), arguments: {} }]), DONE]);
    await project.opened.handle.sessions.sendMessage(project.sessionId, `hi ${project.side}`, [], () => {});
  });
  await each(async (project) => {
    await project.opened.handle.agents.update(
      project.agentId,
      profileOf(project.side).replace("Probe agent", "Reloaded probe agent"),
    );
  });
  await each(async (project) => {
    stubs.scripted([DONE]);
    await project.opened.handle.sessions.sendMessage(project.sessionId, "again", [], () => {});
  });
  await each(async (project) => {
    await project.opened.handle.sessions.destroySession(project.sessionId);
  });
}

describe("session-level events of two projects in one host", () => {
  let two: TwoProjects;

  beforeAll(async () => {
    two = await openTwoProjects();
    await runLifecycle(two);
  });

  afterAll(async () => {
    await two?.close();
  });

  const arrivalsFor = (listener: Side, sessionId: string, event: SessionEventName): number =>
    two.arrivals.filter(
      (arrival) => arrival.listener === listener && arrival.sessionId === sessionId && arrival.event === event,
    ).length;

  it("gives the two projects distinct agents and sessions", () => {
    const { a, b } = two.projects;
    expect(a.agentId).not.toBe(b.agentId);
    expect(a.sessionId).not.toBe(b.sessionId);
  });

  it.each(SESSION_EVENTS)("delivers %s to the listeners of the session's own project only", (event) => {
    const { a, b } = two.projects;
    expect(arrivalsFor("a", a.sessionId, event)).toBeGreaterThan(0);
    expect(arrivalsFor("b", a.sessionId, event), `probe-b saw ${event} of a's session`).toBe(0);
    expect(arrivalsFor("b", b.sessionId, event)).toBeGreaterThan(0);
    expect(arrivalsFor("a", b.sessionId, event), `probe-a saw ${event} of b's session`).toBe(0);
  });
});

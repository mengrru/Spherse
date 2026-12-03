import type { Component, Context, Fiber } from "../../cordis.js";
import type { SessionObserver } from "../sessions/cordis-events.js";
import { SessionRunner } from "./session-runner.js";

export interface SessionComponentConfig {
  agentId: string;
  sessionId: string;
  observer: SessionObserver;
}

function isUnloading(fiber: Fiber): boolean {
  return fiber.uid === null;
}

export const SessionComponent = {
  name: "session",
  inject: ["sessions", "agents", "project", "access", "models"],
  async apply(ctx: Context, { agentId, sessionId, observer }: SessionComponentConfig) {
    const runner = await SessionRunner.open({
      ctx,
      agentId,
      sessionId,
      observer,
      sessions: ctx.sessions,
      agents: ctx.agents,
      project: ctx.project,
      access: ctx.access,
      models: ctx.models,
      runConfig: ctx.sessions.runConfig,
    });
    if (isUnloading(ctx.fiber)) {
      await runner.dispose();
      return;
    }
    ctx.provide("session", runner);
    return () => runner.dispose();
  },
} satisfies Component;

declare module "cordis" {
  interface Context {
    session: SessionRunner;
  }
}

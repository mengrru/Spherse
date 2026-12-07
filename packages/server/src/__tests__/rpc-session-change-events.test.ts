import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SessionChangePayload } from "@spherse/core";
import { closeTestProject, openTestProject, type TestProject } from "./test-core.js";

describe("session change event contract: real project services through rpc", () => {
  let tmpDir: string;
  let project: TestProject;
  let agentId: string;
  let sessionId: string;
  const events: SessionChangePayload[] = [];

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-session-events-"));
    project = await openTestProject(tmpDir, { projectName: "Contract" });
    agentId = (await project.handle.agents.create(undefined, "---\nname: Contract Agent\n---\nbody")).id;
    project.rpc.channels.get("session")!.attach((event) => {
      events.push(event.payload as SessionChangePayload);
    });
  });

  afterAll(async () => {
    await closeTestProject(project);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("sessions.create broadcasts session_updated created", async () => {
    const frame = await project.call("sessions.create", {
      agentId,
      title: "Trip Plan",
    });
    expect(frame).toMatchObject({ type: "result", ok: true });
    sessionId = (frame.data as { sessionId: string }).sessionId;

    expect(events).toContainEqual({ agentId, sessionId, action: "created" });
  });

  it("sessions.rename broadcasts session_updated updated", async () => {
    const frame = await project.call("sessions.rename", {
      agentId,
      sessionId,
      title: "Renamed",
    });
    expect(frame).toMatchObject({ type: "result", ok: true, data: { id: sessionId, title: "Renamed" } });

    expect(events).toContainEqual({ agentId, sessionId, action: "updated" });
  });

  it("sessions.delete for another agent's session is refused and broadcasts nothing", async () => {
    const otherAgentId = (await project.handle.agents.create(undefined, "---\nname: Other Agent\n---\nbody")).id;
    const before = events.length;

    const frame = await project.call("sessions.delete", { agentId: otherAgentId, sessionId });

    expect(frame).toMatchObject({ ok: false, error: { code: 100, message: `Session "${sessionId}" is not available` } });
    expect(events).toHaveLength(before);
    expect((await project.handle.sessions.getSession(agentId, sessionId))?.status).toBe("active");
  });

  it("sessions.delete broadcasts session_updated deleted", async () => {
    const frame = await project.call("sessions.delete", { agentId, sessionId });
    expect(frame).toMatchObject({ type: "result", ok: true, data: { ok: true } });

    expect(events).toContainEqual({ agentId, sessionId, action: "deleted" });
  });
});

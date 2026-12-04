import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  busScope,
  chatScope,
  GLOBAL_BUS_PROJECT_ID,
  type RpcEventFrame,
  type RpcResultFrame,
  type RpcServerFrame,
} from "@spherse/contracts";
import { createMultiProjectServer, type MultiProjectServer } from "../index.js";

type ReplyFrame = Extract<RpcServerFrame, { id: number }>;

interface RpcSocketClient {
  call(method: string, params?: unknown): Promise<RpcResultFrame>;
  subscribe(scope: string): Promise<ReplyFrame>;
  events(): RpcEventFrame[];
  close(): void;
}

function connect(url: string): Promise<RpcSocketClient> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const events: RpcEventFrame[] = [];
    const waiters = new Map<number, (frame: ReplyFrame) => void>();
    let nextId = 0;
    const send = (payload: object): Promise<ReplyFrame> => {
      const id = (nextId += 1);
      return new Promise((done, fail) => {
        waiters.set(id, done);
        socket.send(JSON.stringify({ ...payload, id }));
        setTimeout(() => {
          if (waiters.delete(id)) fail(new Error(`no frame for ${JSON.stringify(payload)}`));
        }, 5000);
      });
    };
    socket.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data)) as RpcServerFrame;
      if (frame.type === "event") events.push(frame);
      if (frame.type === "result" || frame.type === "snapshot") waiters.get(frame.id)?.(frame);
    });
    socket.addEventListener("open", () =>
      resolve({
        call: async (method, params) => {
          const frame = await send({ type: "call", method, ...(params === undefined ? {} : { params }) });
          if (frame.type !== "result") throw new Error(`expected a result frame for ${method}, got "${frame.type}"`);
          return frame;
        },
        subscribe: (scope) => send({ type: "sub", scope }),
        events: () => events,
        close: () => socket.close(),
      }),
    );
    socket.addEventListener("error", () => reject(new Error(`cannot connect to ${url}`)));
  });
}

const AGENT_PROFILE = "---\nname: WS Agent\n---\nbody";

describe("/ws/rpc", () => {
  let server: MultiProjectServer | undefined;
  let client: RpcSocketClient | undefined;
  let root: string;
  let projectId: string;

  afterEach(async () => {
    client?.close();
    await server?.close();
    client = undefined;
    server = undefined;
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  async function start(): Promise<void> {
    server = await createMultiProjectServer({ port: 0 });
    const { port } = server.fastify.server.address() as AddressInfo;
    root = fs.mkdtempSync(path.join(os.tmpdir(), "spherse-ws-rpc-"));
    ({ projectId } = await server.registry.register(root));
    client = await connect(`ws://127.0.0.1:${port}/ws/rpc`);
  }

  it("serves host-level and project-level methods over one connection and maps routing errors", async () => {
    await start();

    expect(await client!.call("connection.info")).toMatchObject({
      type: "result",
      ok: true,
      data: { authRequired: false, apiVersion: "1" },
    });
    expect(await client!.call("connection.projects")).toMatchObject({
      ok: true,
      data: [{ id: projectId, name: path.basename(root) }],
    });
    expect(await client!.call("connection.projectInfo", { projectId })).toMatchObject({
      ok: true,
      data: { id: projectId, rootPath: root },
    });
    const created = await client!.call("agents.create", { projectId, slugBase: "ws-agent", content: AGENT_PROFILE });
    expect(created).toMatchObject({ ok: true, data: { ok: true, id: expect.any(String) } });
    const agentId = (created.data as { id: string }).id;
    const profile = (await client!.call("agents.get", { projectId, id: agentId })).data as {
      slug: string;
      filePath: string;
    };
    expect(profile.slug).toMatch(/^ws-agent(-[a-z0-9]+)?$/);
    expect(fs.existsSync(path.join(root, profile.filePath))).toBe(true);
    expect(await client!.call("settings.getSidePanel", { projectId })).toMatchObject({
      ok: true,
      data: { ok: true, path: null },
    });

    expect(await client!.call("agents.list", { projectId: "missing" })).toEqual({
      type: "result",
      id: expect.any(Number),
      ok: false,
      error: { code: 100, message: "Unknown project" },
    });
    expect(await client!.call("sessions.get", { projectId })).toMatchObject({ ok: false, error: { code: -32602 } });
    expect(await client!.call("sessions.get", { agentId: "a1", sessionId: "s1" })).toMatchObject({
      ok: false,
      error: { code: -32602 },
    });
    expect(await client!.call("marketplace.projects", { unexpected: true })).toMatchObject({
      ok: false,
      error: { code: -32602 },
    });
    expect(await client!.call("nope.nope")).toMatchObject({ ok: false, error: { code: -32601 } });
  });

  it("routes bus subscriptions by scope and reports unsupported channels and projects", async () => {
    await start();
    const debugScope = busScope(GLOBAL_BUS_PROJECT_ID, "debug");

    expect(await client!.subscribe(debugScope)).toMatchObject({ type: "snapshot", events: [] });
    server!.logger.info({ marker: "ws-debug" }, "ws debug line");
    await vi.waitFor(() =>
      expect(client!.events()).toContainEqual(
        expect.objectContaining({ type: "event", scope: debugScope, event: "log", payload: expect.any(Object) }),
      ),
    );
    const log = client!.events().find((frame) => frame.scope === debugScope) as { payload: { line: string } };
    expect(log.payload.line).toContain("ws debug line");

    const agentScope = busScope(projectId, "agent");
    expect(await client!.subscribe(agentScope)).toMatchObject({ type: "snapshot", events: [] });
    await client!.call("agents.create", { projectId, slugBase: "bus-agent", content: AGENT_PROFILE });
    await vi.waitFor(() =>
      expect(client!.events()).toContainEqual(
        expect.objectContaining({
          scope: agentScope,
          event: "agent_updated",
          payload: { agentId: expect.any(String), action: "created" },
        }),
      ),
    );

    expect(await client!.subscribe(busScope(projectId, "debug"))).toMatchObject({
      ok: false,
      error: { code: -32000, message: "Unsupported bus channel: debug" },
    });
    expect(await client!.subscribe(busScope(GLOBAL_BUS_PROJECT_ID, "agent"))).toMatchObject({
      ok: false,
      error: { code: -32000, message: "Unsupported bus channel: agent" },
    });
    expect(await client!.subscribe(busScope("nobody", "agent"))).toMatchObject({
      ok: false,
      error: { code: 100, message: "Unknown project: nobody" },
    });
  });

  it("attaches chat subscriptions to the project it was opened for and rejects them once it is removed", async () => {
    await start();
    const agent = (await client!.call("agents.create", { projectId, slugBase: "ws-agent", content: AGENT_PROFILE }))
      .data as { id: string };
    const session = (await client!.call("sessions.create", { projectId, agentId: agent.id })).data as {
      sessionId: string;
    };
    const scope = chatScope(projectId, agent.id, session.sessionId);

    expect(await client!.subscribe(scope)).toMatchObject({ type: "snapshot", events: [] });
    const record = server!.registry.get(projectId)!;
    await vi.waitFor(() => expect(record.handle.sessions.hasActiveSession(session.sessionId)).toBe(true));

    await server!.registry.remove(projectId);

    expect(await client!.subscribe(chatScope(projectId, agent.id, session.sessionId))).toMatchObject({
      type: "result",
      ok: false,
      error: { code: 100, message: "Unknown project" },
    });
    expect(await client!.call("connection.info")).toMatchObject({ ok: true });
  });
});

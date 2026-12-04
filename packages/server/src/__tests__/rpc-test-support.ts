import type { RpcCallFrame, RpcServerFrame } from "@spherse/contracts";
import { RpcErrorCode } from "@spherse/contracts";
import { createAgentHost } from "@spherse/core";
import { RpcAppError, type RpcLogger } from "@spherse/rpc/host";
import {
  attachAppRpc,
  TieredRpcDispatcher,
  type AnyRpcGroup,
  type ProjectMethodIndex,
  type RpcHandlerEntry,
  type RpcRegistry,
} from "@spherse/rpc/registry";
import { mountGroup, type MountGroupOptions } from "@spherse/rpc/testing";
import { onTestFinished } from "vitest";
import type { RpcDispatchInputs } from "../rpc/dispatch-inputs.js";

export interface ResultFrame {
  type: "result";
  id: number;
  ok: boolean;
  data?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export type MethodTable = Map<string, RpcHandlerEntry>;

export const silentLogger: RpcLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

export const conn = { chatAttachment: () => undefined };

export function methodIndex(table: MethodTable): ProjectMethodIndex {
  return new Map([...table].map(([name, entry]) => [name, { params: entry.params }]));
}

export function rejectUnknownProject(): never {
  throw new RpcAppError(RpcErrorCode.AppNotFound, "Unknown project");
}

export function tableResolver(tables: Record<string, MethodTable>): RpcDispatchInputs["resolveProject"] {
  return (projectId) => {
    const table = tables[projectId];
    return table ? { methods: table } : rejectUnknownProject();
  };
}

export interface FrameHarness {
  receive(payload: unknown): void;
  sent(): unknown[];
}

export interface DispatcherHarness extends FrameHarness {
  dispatch(method: string, params?: Record<string, unknown>): Promise<ResultFrame>;
  call(method: string, params?: Record<string, unknown>): Promise<ResultFrame>;
}

export function createDispatcher(inputs: RpcDispatchInputs, projectId = "p1"): DispatcherHarness {
  const dispatcher = new TieredRpcDispatcher({ ...inputs, logger: silentLogger });
  const sent: string[] = [];
  let nextId = 0;
  const dispatch = async (method: string, params?: Record<string, unknown>): Promise<ResultFrame> => {
    const id = (nextId += 1);
    const frames: RpcServerFrame[] = [];
    await dispatcher.dispatchCall(
      { type: "call", id, method, ...(params === undefined ? {} : { params }) },
      (frame) => frames.push(frame),
      conn,
    );
    if (frames.length !== 1) {
      throw new Error(`expected one result frame for ${method}, got ${frames.length}`);
    }
    return frames[0] as ResultFrame;
  };
  return {
    receive(payload: unknown) {
      const frame = payload as RpcCallFrame;
      if (frame.type !== "call") {
        throw new Error(`the frame harness only dispatches call frames, got "${frame.type}"`);
      }
      void dispatcher.dispatchCall(frame, (result) => sent.push(JSON.stringify(result)), conn);
    },
    sent: () => sent.map((raw) => JSON.parse(raw)),
    dispatch,
    call: (method: string, params: Record<string, unknown> = {}) =>
      dispatch(method, { projectId, ...params }),
  };
}

export function createProjectDispatcher(
  table: MethodTable,
  options: { projectId?: string; appMethods?: MethodTable } = {},
): DispatcherHarness {
  const projectId = options.projectId ?? "p1";
  return createDispatcher(
    {
      appMethods: options.appMethods ?? new Map(),
      projectMethods: methodIndex(table),
      resolveProject: tableResolver({ [projectId]: table }),
    },
    projectId,
  );
}

export async function mountProjectGroup(
  group: AnyRpcGroup,
  options: MountGroupOptions & { projectId?: string } = {},
): Promise<DispatcherHarness> {
  const mounted = await mountGroup(group, options);
  onTestFinished(() => mounted.dispose());
  return createProjectDispatcher(mounted.methods, options);
}

export async function mountAppGroup(
  group: AnyRpcGroup,
  config: Record<string, unknown> = {},
): Promise<DispatcherHarness> {
  const mounted = await mountGroup(group, { config });
  onTestFinished(() => mounted.dispose());
  return createDispatcher({
    appMethods: mounted.methods,
    projectMethods: new Map(),
    resolveProject: tableResolver({}),
  });
}

export async function attachAppGroups(
  groups: ReadonlyArray<AnyRpcGroup>,
  config: Record<string, unknown>,
): Promise<{ rpc: RpcRegistry; harness: DispatcherHarness }> {
  const host = await createAgentHost();
  onTestFinished(() => host.dispose());
  const rpc = await attachAppRpc(host.ctx, { groups, config });
  return {
    rpc,
    harness: createDispatcher({
      appMethods: rpc.methods,
      projectMethods: new Map(),
      resolveProject: tableResolver({}),
    }),
  };
}

export async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

let nextCallId = 0;

export async function callMethod(
  harness: Pick<FrameHarness, "receive" | "sent">,
  method: string,
  params?: unknown,
): Promise<ResultFrame> {
  const id = (nextCallId += 1);
  harness.receive({ type: "call", id, method, ...(params === undefined ? {} : { params }) });
  const poll = () =>
    harness.sent().find((sent) => {
      const candidate = sent as ResultFrame;
      return candidate.type === "result" && candidate.id === id;
    });
  for (let i = 0; i < 200; i += 1) {
    const frame = poll();
    if (frame) return frame as ResultFrame;
    await flush();
  }
  for (let i = 0; i < 100; i += 1) {
    const frame = poll();
    if (frame) return frame as ResultFrame;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`no result frame for ${method}`);
}

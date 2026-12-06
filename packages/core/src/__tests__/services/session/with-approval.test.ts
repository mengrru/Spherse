import { describe, expect, it, vi } from "vitest";
import { Type } from "@sinclair/typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { TypeBoxAgentTool } from "../../../services/session/tool-types.js";
import { withApproval, type ApprovalDecision, type ApprovalGate, type ApprovalRequest } from "../../../services/session/with-approval.js";

const Params = { type: "object", properties: { value: { type: "string" } }, required: ["value"] };

function makeTool<TDetails>(details: TDetails) {
  const execute = vi.fn(async (_toolCallId: string, params: { value: string }, _signal?: AbortSignal) => ({
    content: [{ type: "text" as const, text: `ran ${params.value}` }],
    details,
  }));
  const tool = { name: "dummy", label: "Dummy", description: "d", parameters: Params, execute } as unknown as AgentTool<
    typeof Params,
    TDetails
  >;
  return { tool, execute };
}

function gate(decision: ApprovalDecision): ApprovalGate {
  return { request: vi.fn(async () => decision) };
}

describe("withApproval", () => {
  it("delegates to original execute when approved, passing the call through unchanged", async () => {
    const { tool, execute } = makeTool({ ok: true });
    const approval = gate({ approved: true });
    const wrapped = withApproval(tool, approval);
    const onUpdate = vi.fn();
    const signal = new AbortController().signal;

    const res = await wrapped.execute("tc1", { value: "x" }, signal, onUpdate);

    expect(execute).toHaveBeenCalledWith("tc1", { value: "x" }, signal, onUpdate);
    expect(res.details).toEqual({ ok: true });
    expect(res.content).toEqual([{ type: "text", text: "ran x" }]);
  });

  it("asks the gate with a fresh request id, the tool name and the call arguments", async () => {
    const { tool } = makeTool({ ok: true });
    const approval = gate({ approved: true });

    await withApproval(tool, approval).execute("tc1", { value: "x" });

    expect(approval.request).toHaveBeenCalledTimes(1);
    const request = (approval.request as unknown as { mock: { calls: ApprovalRequest[][] } }).mock.calls[0][0];
    expect(request).toMatchObject({ toolCallId: "tc1", toolName: "dummy", args: { value: "x" } });
    expect(typeof request.requestId).toBe("string");
    expect(request.requestId.length).toBeGreaterThan(0);
  });

  it("returns the rejected result without calling the original when denied", async () => {
    const { tool, execute } = makeTool({ ok: true });
    const wrapped = withApproval(tool, gate({ approved: false, reason: "user said no" }));

    const res = await wrapped.execute("tc1", { value: "x" }, undefined, undefined);

    expect(execute).not.toHaveBeenCalled();
    expect(res.content[0]).toEqual({ type: "text", text: "Execution rejected by user: user said no." });
    expect(res.details).toEqual({ rejected: true, reason: "user said no" });
    expect(res.isError).toBeUndefined();
  });

  it("omits the reason from the rejected result when the gate gives none", async () => {
    const { tool, execute } = makeTool({ ok: true });
    const res = await withApproval(tool, gate({ approved: false })).execute("tc1", { value: "x" });
    expect(execute).not.toHaveBeenCalled();
    expect(res.content).toEqual([{ type: "text", text: "Execution rejected by user." }]);
    expect(res.details).toEqual({ rejected: true, reason: undefined });
  });

  it("fails the call instead of running the tool when no gate is reachable", async () => {
    const { tool, execute } = makeTool({ ok: true });
    const wrapped = withApproval(tool, undefined as never);

    expect(wrapped).not.toBe(tool);
    await expect(wrapped.execute("tc1", { value: "x" })).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });

  it("skips the gate when shouldApprove returns false", async () => {
    const { tool, execute } = makeTool({ ok: true });
    const approvalGate = gate({ approved: false });
    const wrapped = withApproval(tool, approvalGate, (params) => (params as { value: string }).value === "write");

    const res = await wrapped.execute("tc1", { value: "read" }, undefined, undefined);

    expect(approvalGate.request).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalled();
    expect(res.details).toEqual({ ok: true });
  });

  it("still asks the gate when shouldApprove returns true", async () => {
    const { tool, execute } = makeTool({ ok: true });
    const approvalGate = gate({ approved: false });
    const wrapped = withApproval(tool, approvalGate, (params) => (params as { value: string }).value === "write");

    await wrapped.execute("tc1", { value: "write" }, undefined, undefined);

    expect(approvalGate.request).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  });

  it("keeps every other property of the tool and returns the same tool type", () => {
    const { tool } = makeTool({ ok: true });
    tool.executionMode = "sequential";

    const wrapped = withApproval(tool, gate({ approved: true }));

    expect(wrapped).not.toBe(tool);
    expect(wrapped).toMatchObject({ name: "dummy", label: "Dummy", description: "d", parameters: Params, executionMode: "sequential" });
    expect(wrapped.execute).not.toBe(tool.execute);
    expect(tool.executionMode).toBe("sequential");
  });

  it("fails the tool call when the gate itself rejects, without calling the original", async () => {
    const { tool, execute } = makeTool({ ok: true });
    const failing: ApprovalGate = {
      request: vi.fn(async () => {
        throw new Error("session aborted");
      }),
    };

    await expect(withApproval(tool, failing).execute("tc1", { value: "x" })).rejects.toThrow("session aborted");
    expect(execute).not.toHaveBeenCalled();
  });

  it("preserves typed params and details for TypeBoxAgentTool and remains assignable to AgentTool<any>", async () => {
    const Schema = Type.Object({ path: Type.String(), count: Type.Optional(Type.Number()) });
    const typed: TypeBoxAgentTool<typeof Schema, { path: string }> = {
      name: "tb_tool",
      label: "TB Tool",
      description: "typed tool",
      parameters: Schema,
      async execute(_toolCallId, params) {
        return {
          content: [{ type: "text", text: `${params.path}:${params.count ?? 0}` }],
          details: { path: params.path },
        };
      },
    };
    const wrapped = withApproval(typed, gate({ approved: true }));
    const list: AgentTool<any>[] = [wrapped];
    expect(list).toHaveLength(1);

    const res = await wrapped.execute("tc-tb", { path: "a.txt", count: 2 });
    expect(res.content).toEqual([{ type: "text", text: "a.txt:2" }]);
    expect(res.details).toEqual({ path: "a.txt" });
  });
});

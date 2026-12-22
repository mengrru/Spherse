import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { I18nProvider } from "@spherse/i18n/react";
import { renderWithProviders } from "../../test/render";
import { createMockProjectRpc } from "../../test/rpc";
import { MemoryDialog } from "./MemoryDialog";
import type { AgentMemoryEntry } from "../../lib/types";

const entries: AgentMemoryEntry[] = [
  { id: "e1", content: "用户喜欢绿茶", tags: ["偏好"], createdAt: 1, updatedAt: 1 },
  { id: "e2", content: "The project is called Spherse", createdAt: 2, updatedAt: 2 },
];

const handlers = {
  listAgents: vi.fn(async () => [
    { id: "a1", name: "Mem Agent", slug: "mem-agent", memoryEnabled: false },
  ]),
  getMemoryConfig: vi.fn(async (_params: { id: string }) => ({ enabled: false, core: "", coreLimit: 4000 })),
  updateMemoryConfig: vi.fn(async (_params: { id: string; enabled?: boolean; core?: string }) => ({
    enabled: true,
    core: "core",
    coreLimit: 4000,
  })),
  listMemoryEntries: vi.fn(async (_params: { id: string; q?: string }) => ({ entries })),
  updateMemoryEntry: vi.fn(async (params: { id: string; entryId: string; content?: string; tags?: string[] }) => ({
    ...entries[0],
    ...(params.content !== undefined ? { content: params.content } : {}),
    ...(params.tags !== undefined ? { tags: params.tags } : {}),
  })),
  deleteMemoryEntry: vi.fn(async (_params: { id: string; entryId: string }) => ({ ok: true as const })),
};

const mockProjectRpc = createMockProjectRpc({
  "agents.list": () => handlers.listAgents(),
  "agents.getMemoryConfig": (params) => handlers.getMemoryConfig(params),
  "agents.updateMemoryConfig": (params) => handlers.updateMemoryConfig(params),
  "agents.listMemoryEntries": (params) => handlers.listMemoryEntries(params),
  "agents.updateMemoryEntry": (params) => handlers.updateMemoryEntry(params),
  "agents.deleteMemoryEntry": (params) => handlers.deleteMemoryEntry(params),
});

vi.mock("../../lib/use-connection", () => ({
  useProjectRpc: () => mockProjectRpc,
}));

function setup() {
  return renderWithProviders(
    <I18nProvider locale="zh-CN">
      <MemoryDialog open={true} onOpenChange={() => {}} agentId="a1" projectId="p1" />
    </I18nProvider>,
    { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
  );
}

describe("MemoryDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handlers.getMemoryConfig.mockResolvedValue({ enabled: false, core: "", coreLimit: 4000 });
    handlers.listMemoryEntries.mockResolvedValue({ entries });
  });

  it("loads config and entries, renders switch off by default", async () => {
    setup();

    expect(await screen.findByText("用户喜欢绿茶")).toBeInTheDocument();
    expect(screen.getByText("The project is called Spherse")).toBeInTheDocument();
    expect(screen.getByRole("switch")).not.toBeChecked();
    expect(handlers.getMemoryConfig).toHaveBeenCalledWith({ id: "a1" });
  });

  it("saves enabled state and core together", async () => {
    const user = userEvent.setup();
    setup();

    await screen.findByText("用户喜欢绿茶");
    await user.click(screen.getByRole("switch"));
    await user.type(screen.getByLabelText("核心记忆"), "用户偏好简洁回复");
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(handlers.updateMemoryConfig).toHaveBeenCalledWith({
        id: "a1",
        enabled: true,
        core: "用户偏好简洁回复",
      }),
    );
  });

  it("blocks save when core exceeds the limit", async () => {
    handlers.getMemoryConfig.mockResolvedValue({ enabled: true, core: "", coreLimit: 10 });
    const user = userEvent.setup();
    setup();

    await screen.findByText("用户喜欢绿茶");
    await user.type(screen.getByLabelText("核心记忆"), "这一段内容明显超过十个字符的上限");
    expect(screen.getByText(/核心记忆超过长度上限/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(handlers.updateMemoryConfig).not.toHaveBeenCalled();
  });

  it("edits an entry inline and saves immediately", async () => {
    const user = userEvent.setup();
    setup();

    await screen.findByText("用户喜欢绿茶");
    await user.click(screen.getAllByRole("button", { name: "编辑" })[0]);
    const textbox = screen.getByLabelText("记忆内容");
    await user.clear(textbox);
    await user.type(textbox, "用户改喝红茶");
    await user.click(within(textbox.closest("li")!).getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(handlers.updateMemoryEntry).toHaveBeenCalledWith(
        expect.objectContaining({ id: "a1", entryId: "e1", content: "用户改喝红茶" }),
      ),
    );
  });

  it("deletes an entry after confirmation", async () => {
    const user = userEvent.setup();
    setup();

    await screen.findByText("用户喜欢绿茶");
    await user.click(screen.getAllByRole("button", { name: "删除" })[0]);
    const confirmDialog = await screen.findByRole("alertdialog");
    await user.click(within(confirmDialog).getByRole("button", { name: "删除" }));

    await waitFor(() => expect(handlers.deleteMemoryEntry).toHaveBeenCalledWith({ id: "a1", entryId: "e1" }));
  });
});

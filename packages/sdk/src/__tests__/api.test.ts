import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCall = vi.fn();

vi.mock("../runtime/messaging.js", () => ({
  call: mockCall,
}));

const { api } = await import("../runtime/api.js");

describe("api bridge surface", () => {
  beforeEach(() => {
    mockCall.mockReset();
  });

  it("forwards agents and fileTree helpers", () => {
    api.agents.list();
    expect(mockCall).toHaveBeenLastCalledWith("api.call", { op: "agents.list", args: {} });

    api.agents.get("a1");
    expect(mockCall).toHaveBeenLastCalledWith("api.call", { op: "agents.get", args: { id: "a1" } });

    api.fileTree();
    expect(mockCall).toHaveBeenLastCalledWith("api.call", { op: "fileTree", args: {} });
  });

  it("forwards session helpers including listProject, get, messagesPage, and search", () => {
    api.sessions.list("a1");
    expect(mockCall).toHaveBeenLastCalledWith("api.call", { op: "sessions.list", args: { agentId: "a1" } });

    api.sessions.listProject({ perPage: 25 });
    expect(mockCall).toHaveBeenLastCalledWith("api.call", {
      op: "sessions.listProject",
      args: { perPage: 25 },
    });

    api.sessions.get("a1", "s1");
    expect(mockCall).toHaveBeenLastCalledWith("api.call", {
      op: "sessions.get",
      args: { agentId: "a1", id: "s1" },
    });

    api.sessions.messages("a1", "s1");
    expect(mockCall).toHaveBeenLastCalledWith("api.call", {
      op: "sessions.messages",
      args: { agentId: "a1", id: "s1" },
    });

    api.sessions.messagesPage("a1", "s1", { limit: 30, before: 120 });
    expect(mockCall).toHaveBeenLastCalledWith("api.call", {
      op: "sessions.messagesPage",
      args: { agentId: "a1", id: "s1", limit: 30, before: 120 },
    });

    api.sessions.status("a1", "s1");
    expect(mockCall).toHaveBeenLastCalledWith("api.call", {
      op: "sessions.status",
      args: { agentId: "a1", id: "s1" },
    });

    api.sessions.search("budget", { limit: 15 });
    expect(mockCall).toHaveBeenLastCalledWith("api.call", {
      op: "sessions.search",
      args: { q: "budget", limit: 15 },
    });
  });

  it("forwards content helpers", () => {
    api.content.get("notes/a.md");
    expect(mockCall).toHaveBeenLastCalledWith("api.call", {
      op: "content.get",
      args: { path: "notes/a.md" },
    });

    api.content.listDir("notes");
    expect(mockCall).toHaveBeenLastCalledWith("api.call", {
      op: "content.listDir",
      args: { path: "notes" },
    });

    api.content.stat("notes/a.md");
    expect(mockCall).toHaveBeenLastCalledWith("api.call", {
      op: "content.stat",
      args: { path: "notes/a.md" },
    });
  });
});

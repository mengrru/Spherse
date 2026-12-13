import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFire = vi.fn();
const mockCall = vi.fn();

vi.mock("../runtime/messaging.js", () => ({
  fire: mockFire,
  call: mockCall,
}));

const { actions, clipboard, ui } = await import("../runtime/actions.js");

describe("actions surface", () => {
  beforeEach(() => {
    mockFire.mockReset();
    mockCall.mockReset();
  });

  it("createSession calls (request-response) createSession with params", () => {
    mockCall.mockResolvedValue({ sessionId: "s1" });
    actions.createSession({ agentId: "a" });
    expect(mockCall).toHaveBeenCalledWith("createSession", { agentId: "a" });
  });

  it("createSession passes name through with other params", () => {
    mockCall.mockResolvedValue({ sessionId: "s1" });
    actions.createSession({ agentId: "a", name: "Trip Plan", open: false });
    expect(mockCall).toHaveBeenCalledWith("createSession", {
      agentId: "a",
      name: "Trip Plan",
      open: false,
    });
  });

  it("sendMessage calls (request-response) sendMessage", () => {
    actions.sendMessage({ sessionId: "s", message: "m" });
    expect(mockCall).toHaveBeenCalledWith("sendMessage", { sessionId: "s", message: "m" });
  });

  it("uploadFile passes Blob params through with an extended timeout", async () => {
    mockCall.mockResolvedValue({ path: "docs/a.png", bytes: 3, renamed: false });
    const blob = new Blob(["abc"], { type: "image/png" });
    const result = actions.uploadFile({ dirPath: "docs", name: "a.png", data: blob });
    await expect(result).resolves.toEqual({ path: "docs/a.png", bytes: 3, renamed: false });
    expect(mockCall).toHaveBeenCalledWith(
      "uploadFile",
      { dirPath: "docs", name: "a.png", data: blob },
      60_000,
    );
  });

  it("openFile accepts a plain string path", () => {
    actions.openFile("world/x.md");
    expect(mockFire).toHaveBeenCalledWith("openFile", { path: "world/x.md" });
  });

  it("openFile passes through an object including float", () => {
    actions.openFile({ path: "world/x.md", float: true });
    expect(mockFire).toHaveBeenCalledWith("openFile", { path: "world/x.md", float: true });
  });

  it("openExternalLink accepts a plain string url", () => {
    actions.openExternalLink("https://example.com");
    expect(mockFire).toHaveBeenCalledWith("openExternalLink", { url: "https://example.com" });
  });

  it("openSession fires openSession, coercing a string to { sessionId }", () => {
    actions.openSession("s1");
    expect(mockFire).toHaveBeenCalledWith("openSession", { sessionId: "s1" });
  });

  it("openSession passes through an object including float", () => {
    actions.openSession({ sessionId: "s1", float: true });
    expect(mockFire).toHaveBeenCalledWith("openSession", { sessionId: "s1", float: true });
  });

  it("floatSession coerces a string to { sessionId }", () => {
    actions.floatSession("s1");
    expect(mockFire).toHaveBeenCalledWith("floatSession", { sessionId: "s1" });
  });

  it("toast fires showToast with params", () => {
    actions.toast({ variant: "success", message: "hi" });
    expect(mockFire).toHaveBeenCalledWith("showToast", { variant: "success", message: "hi" });
  });

  it("emitAgentTriggerEvent fires its action with params", () => {
    actions.emitAgentTriggerEvent({ eventName: "e" });
    expect(mockFire).toHaveBeenCalledWith("emitAgentTriggerEvent", { eventName: "e" });
  });

  it("splitContent and unsplitContent fire split pane actions", () => {
    actions.splitContent("docs/a.md");
    expect(mockFire).toHaveBeenCalledWith("splitContent", { path: "docs/a.md" });
    actions.unsplitContent();
    expect(mockFire).toHaveBeenCalledWith("unsplitContent", {});
  });

  it("openFile forwards split option", () => {
    actions.openFile({ path: "docs/a.md", split: true });
    expect(mockFire).toHaveBeenCalledWith("openFile", { path: "docs/a.md", split: true });
  });

  it("download calls downloadFile with 60s timeout", () => {
    const blob = new Blob(["hi"], { type: "text/plain" });
    actions.download({ data: blob, filename: "report.txt" });
    expect(mockCall).toHaveBeenCalledWith(
      "downloadFile",
      { data: blob, filename: "report.txt" },
      60_000,
    );
  });

  it("clipboard.writeText calls clipboard.writeText", () => {
    clipboard.writeText("hello");
    expect(mockCall).toHaveBeenCalledWith("clipboard.writeText", { text: "hello" });
  });

  it("ui.confirm calls ui.confirm with 300s timeout", () => {
    ui.confirm({ title: "Delete", message: "Are you sure?", destructive: true });
    expect(mockCall).toHaveBeenCalledWith(
      "ui.confirm",
      { title: "Delete", message: "Are you sure?", destructive: true },
      300_000,
    );
  });
});

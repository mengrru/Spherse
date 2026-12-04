import { describe, expect, it, vi } from "vitest";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { ConflictError } from "../../../errors.js";
import { ToolNamespaces, ContextRegions } from "../../../services/session/turn.js";

const tool = (name: string): AgentTool => ({ name, label: name } as unknown as AgentTool);
const names = (tools: readonly AgentTool[]) => tools.map((entry) => entry.name);

describe("ToolNamespaces", () => {
  it("reset installs the base tools, drops every namespace and commits the base", () => {
    const commit = vi.fn();
    const namespaces = new ToolNamespaces(commit);

    namespaces.reset([tool("read_file"), tool("write_file")]);
    namespaces.replaceNamespace("mcp__", [tool("mcp__a__x")]);
    commit.mockClear();

    namespaces.reset([tool("read_file")]);

    expect(commit).toHaveBeenCalledTimes(1);
    expect(names(commit.mock.calls[0][0])).toEqual(["read_file"]);
    expect(namespaces.namespaces()).toEqual([]);
    expect(namespaces.toolsOf("mcp__")).toEqual([]);
  });

  it("replaceNamespace replaces a whole namespace, keeps the base in front and is idempotent", () => {
    const commit = vi.fn();
    const namespaces = new ToolNamespaces(commit);
    namespaces.reset([tool("a"), tool("b")]);
    commit.mockClear();

    const first = [tool("ns__1"), tool("ns__2")];
    namespaces.replaceNamespace("ns__", first);
    namespaces.replaceNamespace("ns__", first);
    namespaces.replaceNamespace("ns__", first);

    expect(commit).toHaveBeenCalledTimes(3);
    for (const [tools] of commit.mock.calls) {
      expect(names(tools)).toEqual(["a", "b", "ns__1", "ns__2"]);
    }
    expect(namespaces.toolsOf("ns__").map((entry) => entry.name)).toEqual(["ns__1", "ns__2"]);

    namespaces.replaceNamespace("ns__", [tool("ns__3")]);

    expect(names(commit.mock.calls.at(-1)![0])).toEqual(["a", "b", "ns__3"]);
    expect(namespaces.toolsOf("ns__").map((entry) => entry.name)).toEqual(["ns__3"]);
  });

  it("keeps namespaces independent and lists them in first-replacement order", () => {
    const commit = vi.fn();
    const namespaces = new ToolNamespaces(commit);
    namespaces.reset([]);

    namespaces.replaceNamespace("b__", [tool("b__1")]);
    namespaces.replaceNamespace("a__", [tool("a__1")]);
    namespaces.replaceNamespace("b__", [tool("b__2")]);

    expect(namespaces.namespaces()).toEqual(["b__", "a__"]);
    expect(names(commit.mock.calls.at(-1)![0])).toEqual(["b__2", "a__1"]);
  });

  it("removes the namespace when it is replaced with an empty list", () => {
    const commit = vi.fn();
    const namespaces = new ToolNamespaces(commit);
    namespaces.reset([tool("a")]);
    namespaces.replaceNamespace("ns__", [tool("ns__1")]);

    namespaces.replaceNamespace("ns__", []);

    expect(namespaces.namespaces()).toEqual([]);
    expect(names(commit.mock.calls.at(-1)![0])).toEqual(["a"]);
  });

  it("rejects a tool that collides with a base tool and leaves the current tools untouched", () => {
    const commit = vi.fn();
    const namespaces = new ToolNamespaces(commit);
    namespaces.reset([tool("a")]);
    commit.mockClear();

    expect(() => namespaces.replaceNamespace("ns__", [tool("ns__1"), tool("a")])).toThrow(ConflictError);
    expect(() => namespaces.replaceNamespace("ns__", [tool("a")])).toThrow(/Tool "a" in namespace "ns__" conflicts with a mounted tool/);

    expect(commit).not.toHaveBeenCalled();
    expect(namespaces.namespaces()).toEqual([]);
  });

  it("rejects collisions with another namespace and within the same replacement", () => {
    const namespaces = new ToolNamespaces(() => void 0);
    namespaces.reset([]);
    namespaces.replaceNamespace("one__", [tool("shared")]);

    expect(() => namespaces.replaceNamespace("two__", [tool("shared")])).toThrow(/conflicts with namespace "one__"/);
    expect(() => namespaces.replaceNamespace("two__", [tool("x"), tool("x")])).toThrow(
      /Tool "x" in namespace "two__" conflicts with another tool in namespace "two__"/,
    );
  });

  it("lets a namespace replace its own earlier tools without reporting a self-conflict", () => {
    const namespaces = new ToolNamespaces(() => void 0);
    namespaces.reset([]);
    namespaces.replaceNamespace("ns__", [tool("ns__1"), tool("ns__2")]);

    namespaces.replaceNamespace("ns__", [tool("ns__2"), tool("ns__3")]);

    expect(namespaces.toolsOf("ns__").map((entry) => entry.name)).toEqual(["ns__2", "ns__3"]);
  });
});

describe("ContextRegions", () => {
  it("renders the base alone until a region is set", () => {
    const regions = new ContextRegions();

    expect(regions.render("base")).toBe("base");
    expect(regions.render("")).toBe("");
  });

  it("appends regions after the base in kind order regardless of write order", () => {
    const regions = new ContextRegions();

    regions.set("zeta", "<zeta />");
    regions.set("alpha", "<alpha />");
    regions.set("mcp", "<mcp-context />");

    expect(regions.render("base")).toBe("base\n\n<alpha />\n\n<mcp-context />\n\n<zeta />");
    regions.clear();
    regions.set("mcp", "<mcp-context />");
    regions.set("alpha", "<alpha />");
    regions.set("zeta", "<zeta />");
    expect(regions.render("base")).toBe("base\n\n<alpha />\n\n<mcp-context />\n\n<zeta />");
  });

  it("null removes a region, an update keeps the kind order, and blank text is not rendered", () => {
    const regions = new ContextRegions();
    regions.set("mcp", "<mcp-context>old</mcp-context>");
    regions.set("alpha", "<alpha />");

    regions.set("mcp", "<mcp-context>new</mcp-context>");
    expect(regions.render("base")).toBe("base\n\n<alpha />\n\n<mcp-context>new</mcp-context>");

    regions.set("alpha", null);
    expect(regions.render("base")).toBe("base\n\n<mcp-context>new</mcp-context>");

    regions.set("alpha", " \n ");
    expect(regions.render("base")).toBe("base\n\n<mcp-context>new</mcp-context>");

    regions.set("mcp", null);
    expect(regions.render("base")).toBe("base");
  });

  it("clear drops every region", () => {
    const regions = new ContextRegions();
    regions.set("mcp", "<mcp-context />");

    regions.clear();

    expect(regions.render("base")).toBe("base");
  });
});

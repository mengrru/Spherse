import { beforeEach, describe, expect, it } from "vitest";
import {
  extractAgentThemeSlug,
  selectAgentThemeRevision,
  useAgentThemeStore,
} from "./agent-theme-store";

describe("agent-theme-store", () => {
  beforeEach(() => {
    useAgentThemeStore.setState({ byProject: {} });
  });

  it("extracts agent slug from agent theme.css paths only", () => {
    expect(extractAgentThemeSlug(".spherse/agents/writer/theme.css")).toBe("writer");
    expect(extractAgentThemeSlug("agents/writer/theme.css")).toBe("writer");
    expect(extractAgentThemeSlug(".spherse\\agents\\writer\\theme.css")).toBe("writer");
    expect(extractAgentThemeSlug(".spherse/theme.css")).toBeNull();
    expect(extractAgentThemeSlug(".spherse/agents/writer/agent.md")).toBeNull();
  });

  it("bumps only the target agent slug within a project", () => {
    const beforeWriter = selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer");
    const beforeCoder = selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "coder");

    useAgentThemeStore.getState().bumpAgent("p1", "writer");

    expect(selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer")).toBeGreaterThan(
      beforeWriter,
    );
    expect(selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "coder")).toBe(
      beforeCoder,
    );
  });

  it("isolates clearProject reopen floor to the closed project without invalidating other projects", () => {
    useAgentThemeStore.getState().bumpAgent("p1", "writer");
    useAgentThemeStore.getState().bumpAgent("p2", "writer");

    const p1Before = selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer");
    const p2Before = selectAgentThemeRevision(useAgentThemeStore.getState(), "p2", "writer");

    useAgentThemeStore.getState().clearProject("p1");

    expect(useAgentThemeStore.getState().byProject.p1).toBeUndefined();
    expect(selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer")).toBeGreaterThan(
      p1Before,
    );
    expect(selectAgentThemeRevision(useAgentThemeStore.getState(), "p2", "writer")).toBe(p2Before);
  });
});

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { ApiClient } from "../lib/api";
import { useAgentTheme } from "../features/chat/hooks/useAgentTheme";
import {
  extractAgentThemeSlug,
  selectAgentThemeRevision,
  useAgentThemeStore,
} from "./agent-theme-store";

describe("agent-theme-store and useAgentTheme", () => {
  beforeEach(() => {
    useAgentThemeStore.setState({ epoch: 0, byProject: {} });
  });

  it("extracts agent slug from agent theme.css paths only", () => {
    expect(extractAgentThemeSlug(".spherse/agents/writer/theme.css")).toBe("writer");
    expect(extractAgentThemeSlug("agents/writer/theme.css")).toBe("writer");
    expect(extractAgentThemeSlug(".spherse\\agents\\writer\\theme.css")).toBe("writer");
    expect(extractAgentThemeSlug(".spherse/theme.css")).toBeNull();
    expect(extractAgentThemeSlug(".spherse/agents/writer/agent.md")).toBeNull();
  });

  it("keeps a stable revision across remounts and bumps only the target agent", () => {
    const client = {
      getPreviewUrl: (path: string, version?: number) => `http://localhost/preview/${path}?v=${version}`,
    } as unknown as ApiClient;

    const first = renderHook(() => useAgentTheme(client, "a1", "writer", "p1"));
    const initialHref = first.result.current;
    first.unmount();

    const second = renderHook(() => useAgentTheme(client, "a1", "writer", "p1"));
    expect(second.result.current).toBe(initialHref);

    const other = renderHook(() => useAgentTheme(client, "a2", "coder", "p1"));
    const otherInitial = other.result.current;

    useAgentThemeStore.getState().bumpAgent("p1", "writer");
    second.rerender();
    other.rerender();

    expect(second.result.current).not.toBe(initialHref);
    expect(other.result.current).toBe(otherInitial);
  });

  it("bumps all agents on project bump and advances epoch on clearProject", () => {
    const before = selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer");
    useAgentThemeStore.getState().bumpProject("p1");
    const afterBump = selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer");
    expect(afterBump).toBeGreaterThan(before);

    useAgentThemeStore.getState().clearProject("p1");
    expect(useAgentThemeStore.getState().byProject.p1).toBeUndefined();
    const afterClear = selectAgentThemeRevision(useAgentThemeStore.getState(), "p1", "writer");
    expect(afterClear).toBeGreaterThan(afterBump);
  });
});

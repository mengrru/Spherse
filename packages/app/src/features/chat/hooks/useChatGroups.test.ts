import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useChatGroups } from "./useChatGroups";
import { useChatSessionStore } from "../runtime/session-store";
import { createSessionState } from "../runtime/session-state";
import type { ChatEntry } from "../model/entry";

function setSessionEntries(sessionId: string, entries: ChatEntry[], streaming = false) {
  const base = useChatSessionStore.getState().sessions[sessionId] ?? createSessionState(sessionId, "p1", "a1", 1);
  useChatSessionStore.setState({
    sessions: {
      ...useChatSessionStore.getState().sessions,
      [sessionId]: { ...base, entries, streaming },
    },
  });
}

beforeEach(() => {
  useChatSessionStore.setState({ sessions: {} });
});

afterEach(() => {
  cleanup();
  useChatSessionStore.setState({ sessions: {} });
});

describe("useChatGroups", () => {
  it("reuses unchanged historical MessageGroup references while the latest turn streams", () => {
    const u1: ChatEntry = { kind: "user", id: "u1", seq: 1, text: "first" };
    const a1: ChatEntry = { kind: "assistant", id: "a1", seq: 2, text: "answer 1", toolCalls: [] };
    const u2: ChatEntry = { kind: "user", id: "u2", seq: 3, text: "second" };
    const a2Start: ChatEntry = { kind: "assistant", id: "m1", streamId: "m1", text: "par", toolCalls: [], streaming: true };

    setSessionEntries("s1", [u1, a1, u2, a2Start], true);
    const { result } = renderHook(() => useChatGroups("s1"));
    const firstTurnRef = result.current.groups[0];
    const secondTurnRef = result.current.groups[1];

    const a2Next: ChatEntry = { ...a2Start, text: "partial stream" };
    act(() => {
      setSessionEntries("s1", [u1, a1, u2, a2Next], true);
    });

    expect(result.current.groups[0]).toBe(firstTurnRef);
    expect(result.current.groups[1]).not.toBe(secondTurnRef);
    expect(result.current.groups[1].bubbles[1]).toMatchObject({ text: "partial stream" });
  });

  it("updates groups properly after loadMore prepends history or turn withdrawal truncates entries", () => {
    const u1: ChatEntry = { kind: "user", id: "u1", seq: 10, text: "old" };
    const a1: ChatEntry = { kind: "assistant", id: "a1", seq: 11, text: "old reply", toolCalls: [] };
    const u2: ChatEntry = { kind: "user", id: "u2", seq: 20, text: "recent" };
    const a2: ChatEntry = { kind: "assistant", id: "a2", seq: 21, text: "recent reply", toolCalls: [] };

    setSessionEntries("s1", [u2, a2], false);
    const { result } = renderHook(() => useChatGroups("s1"));
    const recentRef = result.current.groups[0];

    act(() => {
      setSessionEntries("s1", [u1, a1, u2, a2], false);
    });
    expect(result.current.groups).toHaveLength(2);
    expect(result.current.groups[1]).toBe(recentRef);

    act(() => {
      setSessionEntries("s1", [u1, a1], false);
    });
    expect(result.current.groups).toHaveLength(1);
    expect(result.current.groups[0].user?.id).toBe("u1");
  });
});

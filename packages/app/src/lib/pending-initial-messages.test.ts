import { beforeEach, describe, expect, it } from "vitest";
import {
  clearAllPendingInitialMessages,
  clearPendingInitialMessage,
  clearProjectPendingInitialMessages,
  consumePendingInitialMessage,
  hasPendingInitialMessage,
  setPendingInitialMessage,
} from "./pending-initial-messages";

describe("pending-initial-messages", () => {
  beforeEach(() => {
    clearAllPendingInitialMessages();
  });

  it("sets and consumes an initial message once per session", () => {
    setPendingInitialMessage("p1", "s1", "hello");
    expect(hasPendingInitialMessage("p1", "s1")).toBe(true);
    expect(consumePendingInitialMessage("p1", "s1")).toBe("hello");
    expect(hasPendingInitialMessage("p1", "s1")).toBe(false);
    expect(consumePendingInitialMessage("p1", "s1")).toBeUndefined();
  });

  it("clears individual sessions and whole projects without affecting other projects", () => {
    setPendingInitialMessage("p1", "s1", "a");
    setPendingInitialMessage("p1", "s2", "b");
    setPendingInitialMessage("p2", "s3", "c");

    clearPendingInitialMessage("p1", "s1");
    expect(hasPendingInitialMessage("p1", "s1")).toBe(false);
    expect(hasPendingInitialMessage("p1", "s2")).toBe(true);

    clearProjectPendingInitialMessages("p1");
    expect(hasPendingInitialMessage("p1", "s2")).toBe(false);
    expect(hasPendingInitialMessage("p2", "s3")).toBe(true);
  });
});

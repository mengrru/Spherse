import { describe, expect, it } from "vitest";
import { RESERVED_EVENT_PREFIX } from "../../../plugins/trigger/validation.js";
import {
  isValidCron,
  isReservedEventName,
  requiresTargetSession,
} from "../../../plugins/trigger/validation.js";

describe("trigger/validation (./trigger/validation subpath)", () => {
  it("isValidCron accepts 5- and 6-field expressions and rejects garbage", () => {
    expect(isValidCron("0 9 * * *")).toBe(true);
    expect(isValidCron("*/30 * * * *")).toBe(true);
    expect(isValidCron("0 0 9 * * MON")).toBe(true);
    expect(isValidCron("not a cron")).toBe(false);
    expect(isValidCron("foo bar baz qux quux")).toBe(false);
  });

  it("isReservedEventName only guards the sp: prefix", () => {
    expect(RESERVED_EVENT_PREFIX).toBe("sp:");
    expect(isReservedEventName("sp:time-tick")).toBe(true);
    expect(isReservedEventName("sp:")).toBe(true);
    expect(isReservedEventName("chapter-done")).toBe(false);
    expect(isReservedEventName("sp")).toBe(false);
  });

  it("requiresTargetSession only for existing_session without a target", () => {
    expect(requiresTargetSession("existing_session", undefined)).toBe(true);
    expect(requiresTargetSession("existing_session", "s1")).toBe(false);
    expect(requiresTargetSession("new_session", undefined)).toBe(false);
    expect(requiresTargetSession("reusable_session", undefined)).toBe(false);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkConfirmRateLimit,
  checkDownloadRateLimit,
  checkRateLimit,
  isRateLimitWhitelisted,
  RATE_LIMIT_WHITELIST,
  recordConfirmCancel,
  resetRateLimit,
} from "./rate-limit";

const MAX_CALLS_PER_MINUTE = 30;

describe("rate-limit", () => {
  beforeEach(() => resetRateLimit());
  afterEach(() => resetRateLimit());

  it("allows up to MAX_CALLS_PER_MINUTE non-whitelisted calls then blocks", () => {
    for (let i = 0; i < MAX_CALLS_PER_MINUTE; i++) {
      expect(checkRateLimit("openFile")).toBe(true);
    }
    expect(checkRateLimit("openFile")).toBe(false);
  });

  it("includes read-only data, api.call, runtime.get, and host.get in the whitelist", () => {
    expect(RATE_LIMIT_WHITELIST.has("data.read")).toBe(true);
    expect(RATE_LIMIT_WHITELIST.has("data.get")).toBe(true);
    expect(RATE_LIMIT_WHITELIST.has("data.keys")).toBe(true);
    expect(RATE_LIMIT_WHITELIST.has("data.entries")).toBe(true);
    expect(RATE_LIMIT_WHITELIST.has("data.query")).toBe(true);
    expect(RATE_LIMIT_WHITELIST.has("host.get")).toBe(true);
    expect(RATE_LIMIT_WHITELIST.has("api.call")).toBe(true);
    expect(RATE_LIMIT_WHITELIST.has("runtime.get")).toBe(true);
    expect(RATE_LIMIT_WHITELIST.has("data.mutate")).toBe(false);
    expect(isRateLimitWhitelisted("data.read")).toBe(true);
    expect(isRateLimitWhitelisted("api.call")).toBe(true);
    expect(isRateLimitWhitelisted("runtime.get")).toBe(true);
    expect(isRateLimitWhitelisted("host.get")).toBe(true);
  });

  it("never rate-limits whitelisted actions regardless of call count", () => {
    for (let i = 0; i < MAX_CALLS_PER_MINUTE * 5; i++) {
      expect(checkRateLimit("data.get")).toBe(true);
    }
  });

  it("whitelisted calls do not consume the shared quota", () => {
    for (let i = 0; i < MAX_CALLS_PER_MINUTE * 3; i++) {
      expect(checkRateLimit("data.get")).toBe(true);
    }
    for (let i = 0; i < MAX_CALLS_PER_MINUTE; i++) {
      expect(checkRateLimit("openFile")).toBe(true);
    }
    expect(checkRateLimit("openFile")).toBe(false);
  });

  it("does not whitelist write actions, dedicated-limit actions, or unknown actions", () => {
    expect(isRateLimitWhitelisted("data.set")).toBe(false);
    expect(isRateLimitWhitelisted("data.delete")).toBe(false);
    expect(isRateLimitWhitelisted("data.mutate")).toBe(false);
    expect(isRateLimitWhitelisted("downloadFile")).toBe(false);
    expect(isRateLimitWhitelisted("ui.confirm")).toBe(false);
    expect(isRateLimitWhitelisted("unknownAction")).toBe(false);
  });

  it("rate-limits data.mutate under the generic bucket while skipping double-counting for downloadFile and ui.confirm", () => {
    const frame = {} as MessageEventSource;
    for (let i = 0; i < 10; i++) {
      expect(checkRateLimit("downloadFile", frame)).toBe(true);
      expect(checkRateLimit("ui.confirm", frame)).toBe(true);
    }
    for (let i = 0; i < MAX_CALLS_PER_MINUTE; i++) {
      expect(checkRateLimit("data.mutate", frame)).toBe(true);
    }
    expect(checkRateLimit("data.mutate", frame)).toBe(false);
    expect(checkRateLimit("downloadFile", frame)).toBe(true);
    expect(checkRateLimit("ui.confirm", frame)).toBe(true);
  });

  it("isolates per-frame quotas while enforcing the global cap", () => {
    const frameA = {} as MessageEventSource;
    const frameB = {} as MessageEventSource;
    for (let i = 0; i < MAX_CALLS_PER_MINUTE; i++) {
      expect(checkRateLimit("openFile", frameA)).toBe(true);
    }
    expect(checkRateLimit("openFile", frameA)).toBe(false);
    expect(checkRateLimit("openFile", frameB)).toBe(true);
  });

  it("enforces dedicated per-frame and global download limits", () => {
    const frameA = {} as MessageEventSource;
    for (let i = 0; i < 10; i++) {
      expect(checkDownloadRateLimit(frameA)).toBe(true);
    }
    expect(checkDownloadRateLimit(frameA)).toBe(false);

    for (let f = 0; f < 2; f++) {
      const other = {} as MessageEventSource;
      for (let i = 0; i < 10; i++) {
        expect(checkDownloadRateLimit(other)).toBe(true);
      }
    }
    expect(checkDownloadRateLimit({} as MessageEventSource)).toBe(false);
  });

  it("enforces confirm per-frame limit and post-cancel cooldown", () => {
    vi.useFakeTimers();
    try {
      const frame = {} as MessageEventSource;
      expect(checkConfirmRateLimit(frame)).toBe(true);
      recordConfirmCancel(frame);
      expect(checkConfirmRateLimit(frame)).toBe(false);
      vi.advanceTimersByTime(3_001);
      expect(checkConfirmRateLimit(frame)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("evicts stale timestamps after the window expires", () => {
    vi.useFakeTimers();
    try {
      for (let i = 0; i < MAX_CALLS_PER_MINUTE; i++) {
        expect(checkRateLimit("openFile")).toBe(true);
      }
      expect(checkRateLimit("openFile")).toBe(false);
      vi.advanceTimersByTime(61_000);
      expect(checkRateLimit("openFile")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

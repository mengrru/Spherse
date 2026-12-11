import { describe, expect, it } from "vitest";
import {
  getNextCronTime,
  isValidCronExpression,
  parseCron,
} from "../../../plugins/trigger/cron.js";

describe("cron parser", () => {
  describe("validation", () => {
    it("accepts standard 5-field and 6-field expressions", () => {
      expect(isValidCronExpression("* * * * *")).toBe(true);
      expect(isValidCronExpression("0 9 * * *")).toBe(true);
      expect(isValidCronExpression("*/30 * * * *")).toBe(true);
      expect(isValidCronExpression("5/15 8-18 * * MON-FRI")).toBe(true);
      expect(isValidCronExpression("0 0 9 * * MON")).toBe(true);
      expect(isValidCronExpression("30 15 10 * JAN-MAR 5-7")).toBe(true);
      expect(isValidCronExpression("0 9 * * FRI-SUN")).toBe(true);
      expect(isValidCronExpression("0 9 ? * MON")).toBe(true);
      expect(isValidCronExpression("0 9 15 * ?")).toBe(true);
      expect(isValidCronExpression("0 0 1 1 *")).toBe(true);
      expect(isValidCronExpression("0 9 * * 0,7")).toBe(true);
    });

    it("accepts common @aliases case-insensitively", () => {
      for (const alias of [
        "@yearly",
        "@annually",
        "@monthly",
        "@weekly",
        "@daily",
        "@midnight",
        "@hourly",
        "@DAILY",
      ]) {
        expect(isValidCronExpression(alias), alias).toBe(true);
      }
    });

    it("rejects invalid syntax, out-of-range, trailing garbage, and bad ranges", () => {
      const bad = [
        "",
        "   ",
        "* * * *",
        "* * * * * * *",
        "not a cron",
        "foo bar baz qux quux",
        "60 * * * *",
        "* 24 * * *",
        "* * 0 * *",
        "* * 32 * *",
        "* * * 0 *",
        "* * * 13 *",
        "* * * * 8",
        "1abc * * * *",
        "*/0 * * * *",
        "*/-1 * * * *",
        "10-5 * * * *",
        "5-2 * * * *",
        "1,,2 * * * *",
        ",1 * * * *",
        "1, * * * *",
        "1/2/3 * * * *",
        "? * * * *",
        "* ? * * *",
        "@unknown",
        "0 0 31 2 *",
      ];
      for (const expr of bad) {
        expect(isValidCronExpression(expr), expr).toBe(false);
      }
    });
  });

  describe("field expansion", () => {
    it("expands a/n step as a..max/n (Vixie semantics)", () => {
      const parsed = parseCron("5/15 * * * *");
      expect([...parsed.minutes]).toEqual([5, 20, 35, 50]);
    });

    it("expands 5-7 and FRI-SUN to include Friday, Saturday, and Sunday (0)", () => {
      expect([...parseCron("0 9 * * 5-7").dows]).toEqual([0, 5, 6]);
      expect([...parseCron("0 9 * * FRI-SUN").dows]).toEqual([0, 5, 6]);
      expect([...parseCron("0 9 * * sun").dows]).toEqual([0]);
    });

    it("expands month names case-insensitively", () => {
      expect([...parseCron("0 9 1 jan,JUN-aug,DEC *").months]).toEqual([1, 6, 7, 8, 12]);
    });
  });

  describe("nextDate calculation", () => {
    it("advances to next minute for 5-field every-minute cron", () => {
      const base = new Date(2026, 7, 20, 9, 0, 0, 0).getTime();
      const next = getNextCronTime("* * * * *", base);
      expect(next).toEqual(new Date(2026, 7, 20, 9, 1, 0, 0));
    });

    it("advances to next second for 6-field cron", () => {
      const base = new Date(2026, 7, 20, 9, 0, 10, 500).getTime();
      const next = getNextCronTime("*/15 * * * * *", base);
      expect(next).toEqual(new Date(2026, 7, 20, 9, 0, 15, 0));
    });

    it("strictly returns a timestamp greater than now", () => {
      const exact = new Date(2026, 7, 20, 9, 30, 0, 0).getTime();
      const next = getNextCronTime("30 9 * * *", exact);
      expect(next).toEqual(new Date(2026, 7, 21, 9, 30, 0, 0));
      expect(next!.getTime()).toBeGreaterThan(exact);
    });

    it("crosses month and year boundaries without day-of-month rollover bugs", () => {
      const jan31 = new Date(2026, 0, 31, 10, 0, 0, 0).getTime();
      const nextFeb = getNextCronTime("0 9 15 2 *", jan31);
      expect(nextFeb).toEqual(new Date(2026, 1, 15, 9, 0, 0, 0));

      const dec31 = new Date(2026, 11, 31, 23, 59, 0, 0).getTime();
      const nextYear = getNextCronTime("0 0 1 1 *", dec31);
      expect(nextYear).toEqual(new Date(2027, 0, 1, 0, 0, 0, 0));
    });

    it("handles leap year Feb 29", () => {
      const start = new Date(2025, 0, 1, 0, 0, 0, 0).getTime();
      const next = getNextCronTime("0 12 29 2 *", start);
      expect(next).toEqual(new Date(2028, 1, 29, 12, 0, 0, 0));
    });

    it("uses OR semantics when both DOM and DOW are restricted", () => {
      // 2026-08-01 is Saturday (6); Aug 3 is Monday (1); Aug 15 is Saturday
      const start = new Date(2026, 7, 1, 0, 0, 0, 0).getTime();
      const next1 = getNextCronTime("0 9 15 * MON", start);
      expect(next1).toEqual(new Date(2026, 7, 3, 9, 0, 0, 0));

      const startAfterMon = new Date(2026, 7, 10, 10, 0, 0, 0).getTime();
      const next2 = getNextCronTime("0 9 15 * MON", startAfterMon);
      expect(next2).toEqual(new Date(2026, 7, 15, 9, 0, 0, 0));
    });

    it("handles @daily, @hourly, @weekly, @monthly, @yearly aliases", () => {
      const start = new Date(2026, 5, 10, 14, 30, 0, 0).getTime();
      expect(getNextCronTime("@hourly", start)).toEqual(new Date(2026, 5, 10, 15, 0, 0, 0));
      expect(getNextCronTime("@daily", start)).toEqual(new Date(2026, 5, 11, 0, 0, 0, 0));
      expect(getNextCronTime("@monthly", start)).toEqual(new Date(2026, 6, 1, 0, 0, 0, 0));
      expect(getNextCronTime("@yearly", start)).toEqual(new Date(2027, 0, 1, 0, 0, 0, 0));
    });

    it("returns null for invalid cron", () => {
      expect(getNextCronTime("not-a-cron", Date.now())).toBeNull();
    });
  });
});

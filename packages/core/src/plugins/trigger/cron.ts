const ALIASES: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

const MONTH_NAMES: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

const DOW_NAMES: Record<string, number> = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

const DIGITS_RE = /^\d+$/;
const MAX_SEARCH_YEARS = 8;
const MAX_ITERATIONS = 5000;

export interface ParsedCron {
  readonly seconds: readonly number[];
  readonly minutes: readonly number[];
  readonly hours: readonly number[];
  readonly doms: readonly number[];
  readonly months: readonly number[];
  readonly dows: readonly number[];
  readonly domWildcard: boolean;
  readonly dowWildcard: boolean;
}

interface FieldSpec {
  min: number;
  max: number;
  allowQuestion?: boolean;
  names?: Record<string, number>;
  normalizeDow?: boolean;
}

function parseValue(token: string, spec: FieldSpec, isRangeEnd: boolean, rangeStart?: number): number {
  const upper = token.toUpperCase();
  if (spec.names && Object.hasOwn(spec.names, upper)) {
    const val = spec.names[upper];
    if (spec.normalizeDow && isRangeEnd && val === 0 && rangeStart !== undefined && rangeStart > 0) {
      return 7;
    }
    return val;
  }
  if (!DIGITS_RE.test(token)) {
    throw new Error(`Invalid cron token: ${token}`);
  }
  const num = Number(token);
  if (num < spec.min || num > spec.max) {
    throw new Error(`Cron value out of range: ${token}`);
  }
  return num;
}

function parseField(raw: string, spec: FieldSpec): { values: number[]; wildcard: boolean } {
  if (raw === "?") {
    if (!spec.allowQuestion) throw new Error(`Invalid cron token: ${raw}`);
    const end = spec.normalizeDow ? 6 : spec.max;
    const values: number[] = [];
    for (let v = spec.min; v <= end; v += 1) values.push(v);
    return { values, wildcard: true };
  }
  const wildcard = raw === "*";
  const parts = raw.split(",");
  const set = new Set<number>();

  for (const part of parts) {
    if (!part) throw new Error(`Empty cron segment in "${raw}"`);
    const slashParts = part.split("/");
    if (slashParts.length > 2) throw new Error(`Invalid cron step in "${part}"`);

    const [rangePart, stepPart] = slashParts;
    let step = 1;
    if (stepPart !== undefined) {
      if (!DIGITS_RE.test(stepPart)) throw new Error(`Invalid cron step: ${stepPart}`);
      step = Number(stepPart);
      if (step < 1) throw new Error(`Cron step must be >= 1: ${stepPart}`);
    }

    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = spec.min;
      end = spec.normalizeDow ? 6 : spec.max;
    } else if (rangePart.includes("-")) {
      const dashParts = rangePart.split("-");
      if (dashParts.length !== 2 || !dashParts[0] || !dashParts[1]) {
        throw new Error(`Invalid cron range: ${rangePart}`);
      }
      start = parseValue(dashParts[0], spec, false);
      end = parseValue(dashParts[1], spec, true, start);
      if (start > end) {
        throw new Error(`Reversed cron range: ${rangePart}`);
      }
    } else {
      start = parseValue(rangePart, spec, false);
      end = stepPart !== undefined ? (spec.normalizeDow ? 6 : spec.max) : start;
      if (spec.normalizeDow && start === 7 && stepPart !== undefined) {
        start = 0;
      }
    }

    for (let v = start; v <= end; v += step) {
      set.add(spec.normalizeDow && v === 7 ? 0 : v);
    }
  }

  if (set.size === 0) throw new Error(`Cron field resolved to empty set: ${raw}`);
  return { values: [...set].sort((a, b) => a - b), wildcard };
}

function hasValidCalendarDay(months: readonly number[], doms: readonly number[], domWildcard: boolean): boolean {
  if (domWildcard) return true;
  const maxDaysPerMonth: Record<number, number> = {
    1: 31,
    2: 29,
    3: 31,
    4: 30,
    5: 31,
    6: 30,
    7: 31,
    8: 31,
    9: 30,
    10: 31,
    11: 30,
    12: 31,
  };
  for (const m of months) {
    const maxDay = maxDaysPerMonth[m];
    if (doms.some((d) => d <= maxDay)) return true;
  }
  return false;
}

export function parseCron(expression: string): ParsedCron {
  const trimmed = expression.trim();
  if (!trimmed) throw new Error("Empty cron expression");

  const resolved = trimmed.startsWith("@") ? ALIASES[trimmed.toLowerCase()] : trimmed;
  if (!resolved) throw new Error(`Unknown cron alias: ${trimmed}`);

  const fields = resolved.split(/\s+/);
  if (fields.length !== 5 && fields.length !== 6) {
    throw new Error(`Expected 5 or 6 cron fields, got ${fields.length}`);
  }

  const hasSeconds = fields.length === 6;
  const secField = hasSeconds ? parseField(fields[0], { min: 0, max: 59 }) : { values: [0], wildcard: false };
  const offset = hasSeconds ? 1 : 0;

  const minField = parseField(fields[offset], { min: 0, max: 59 });
  const hourField = parseField(fields[offset + 1], { min: 0, max: 23 });
  const domField = parseField(fields[offset + 2], { min: 1, max: 31, allowQuestion: true });
  const monthField = parseField(fields[offset + 3], { min: 1, max: 12, names: MONTH_NAMES });
  const dowField = parseField(fields[offset + 4], {
    min: 0,
    max: 7,
    allowQuestion: true,
    names: DOW_NAMES,
    normalizeDow: true,
  });

  if (dowField.wildcard && !hasValidCalendarDay(monthField.values, domField.values, domField.wildcard)) {
    throw new Error(`Cron day/month combination can never occur: ${expression}`);
  }

  return {
    seconds: secField.values,
    minutes: minField.values,
    hours: hourField.values,
    doms: domField.values,
    months: monthField.values,
    dows: dowField.values,
    domWildcard: domField.wildcard,
    dowWildcard: dowField.wildcard,
  };
}

export function isValidCronExpression(expression: string): boolean {
  try {
    parseCron(expression);
    return true;
  } catch {
    return false;
  }
}

function nextInSorted(list: readonly number[], value: number): number | undefined {
  for (const item of list) {
    if (item >= value) return item;
  }
  return undefined;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function getNextCronTime(expression: string, now = Date.now()): Date | null {
  let parsed: ParsedCron;
  try {
    parsed = parseCron(expression);
  } catch {
    return null;
  }

  const domSet = new Set(parsed.doms);
  const dowSet = new Set(parsed.dows);
  const start = new Date(Math.floor(now / 1000) * 1000 + 1000);

  let year = start.getFullYear();
  let month = start.getMonth() + 1;
  let day = start.getDate();
  let hour = start.getHours();
  let minute = start.getMinutes();
  let second = start.getSeconds();
  const maxYear = year + MAX_SEARCH_YEARS;

  const advanceDay = (): void => {
    day += 1;
    hour = parsed.hours[0];
    minute = parsed.minutes[0];
    second = parsed.seconds[0];
    if (day > daysInMonth(year, month)) {
      day = 1;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
  };

  for (let i = 0; i < MAX_ITERATIONS && year <= maxYear; i += 1) {
    const nextMonth = nextInSorted(parsed.months, month);
    if (nextMonth === undefined) {
      year += 1;
      month = parsed.months[0];
      day = 1;
      hour = parsed.hours[0];
      minute = parsed.minutes[0];
      second = parsed.seconds[0];
      continue;
    }
    if (nextMonth !== month) {
      month = nextMonth;
      day = 1;
      hour = parsed.hours[0];
      minute = parsed.minutes[0];
      second = parsed.seconds[0];
    }

    const dim = daysInMonth(year, month);
    let matchedDay: number | undefined;
    for (let d = day; d <= dim; d += 1) {
      const domOk = domSet.has(d);
      const dowOk = dowSet.has(new Date(year, month - 1, d).getDay());
      const dayOk = !parsed.domWildcard && !parsed.dowWildcard ? domOk || dowOk : domOk && dowOk;
      if (dayOk) {
        matchedDay = d;
        break;
      }
    }
    if (matchedDay === undefined) {
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
      day = 1;
      hour = parsed.hours[0];
      minute = parsed.minutes[0];
      second = parsed.seconds[0];
      continue;
    }
    if (matchedDay !== day) {
      day = matchedDay;
      hour = parsed.hours[0];
      minute = parsed.minutes[0];
      second = parsed.seconds[0];
    }

    const nextHour = nextInSorted(parsed.hours, hour);
    if (nextHour === undefined) {
      advanceDay();
      continue;
    }
    if (nextHour !== hour) {
      hour = nextHour;
      minute = parsed.minutes[0];
      second = parsed.seconds[0];
    }

    const nextMinute = nextInSorted(parsed.minutes, minute);
    if (nextMinute === undefined) {
      hour += 1;
      minute = parsed.minutes[0];
      second = parsed.seconds[0];
      if (hour > 23) advanceDay();
      continue;
    }
    if (nextMinute !== minute) {
      minute = nextMinute;
      second = parsed.seconds[0];
    }

    const nextSecond = nextInSorted(parsed.seconds, second);
    if (nextSecond === undefined) {
      minute += 1;
      second = parsed.seconds[0];
      if (minute > 59) {
        minute = 0;
        hour += 1;
        if (hour > 23) advanceDay();
      }
      continue;
    }
    second = nextSecond;

    const candidate = new Date(year, month - 1, day, hour, minute, second, 0);
    if (
      candidate.getFullYear() !== year ||
      candidate.getMonth() !== month - 1 ||
      candidate.getDate() !== day ||
      candidate.getHours() !== hour ||
      candidate.getMinutes() !== minute ||
      candidate.getSeconds() !== second
    ) {
      year = candidate.getFullYear();
      month = candidate.getMonth() + 1;
      day = candidate.getDate();
      hour = candidate.getHours();
      minute = candidate.getMinutes();
      second = candidate.getSeconds();
      continue;
    }

    if (candidate.getTime() <= now) {
      second += 1;
      if (second > 59) {
        second = 0;
        minute += 1;
        if (minute > 59) {
          minute = 0;
          hour += 1;
          if (hour > 23) advanceDay();
        }
      }
      continue;
    }

    return candidate;
  }

  return null;
}

const MAX_CALLS_PER_FRAME_PER_MINUTE = 30;
const MAX_GLOBAL_CALLS_PER_MINUTE = 120;
const MAX_DOWNLOADS_PER_FRAME_PER_MINUTE = 10;
const MAX_GLOBAL_DOWNLOADS_PER_MINUTE = 30;
const MAX_CONFIRMS_PER_FRAME_PER_MINUTE = 5;
const CONFIRM_CANCEL_COOLDOWN_MS = 3_000;
const WINDOW_MS = 60_000;

let frameTimestamps = new WeakMap<MessageEventSource, number[]>();
const globalTimestamps: number[] = [];

let downloadFrameTimestamps = new WeakMap<MessageEventSource, number[]>();
const downloadGlobalTimestamps: number[] = [];

let confirmFrameTimestamps = new WeakMap<MessageEventSource, number[]>();
let confirmCancelCooldown = new WeakMap<MessageEventSource, number>();

export const RATE_LIMIT_WHITELIST: ReadonlySet<string> = new Set([
  "data.read",
  "data.get",
  "data.keys",
  "data.entries",
  "data.query",
  "host.get",
  "api.call",
  "runtime.get",
]);

const DEDICATED_RATE_LIMIT_ACTIONS: ReadonlySet<string> = new Set([
  "downloadFile",
  "ui.confirm",
]);

export function isRateLimitWhitelisted(action: string): boolean {
  return RATE_LIMIT_WHITELIST.has(action);
}

function pruneWindow(list: number[], cutoff: number): void {
  while (list.length > 0 && list[0] < cutoff) {
    list.shift();
  }
}

function checkBucket(
  map: WeakMap<MessageEventSource, number[]>,
  globalList: number[] | null,
  source: MessageEventSource | null | undefined,
  perFrameLimit: number,
  globalLimit: number | null,
): boolean {
  const now = Date.now();
  const cutoff = now - WINDOW_MS;

  if (globalList && globalLimit !== null) {
    pruneWindow(globalList, cutoff);
    if (globalList.length >= globalLimit) return false;
  }

  let frameList: number[] | undefined;
  if (source) {
    frameList = map.get(source);
    if (!frameList) {
      frameList = [];
      map.set(source, frameList);
    }
    pruneWindow(frameList, cutoff);
    if (frameList.length >= perFrameLimit) return false;
  }

  if (globalList) globalList.push(now);
  if (frameList) frameList.push(now);
  return true;
}

export function checkRateLimit(action: string, source?: MessageEventSource | null): boolean {
  if (isRateLimitWhitelisted(action) || DEDICATED_RATE_LIMIT_ACTIONS.has(action)) return true;
  if (!source) {
    const now = Date.now();
    const cutoff = now - WINDOW_MS;
    pruneWindow(globalTimestamps, cutoff);
    if (globalTimestamps.length >= MAX_CALLS_PER_FRAME_PER_MINUTE) return false;
    globalTimestamps.push(now);
    return true;
  }
  return checkBucket(
    frameTimestamps,
    globalTimestamps,
    source,
    MAX_CALLS_PER_FRAME_PER_MINUTE,
    MAX_GLOBAL_CALLS_PER_MINUTE,
  );
}

export function checkDownloadRateLimit(source?: MessageEventSource | null): boolean {
  return checkBucket(
    downloadFrameTimestamps,
    downloadGlobalTimestamps,
    source,
    MAX_DOWNLOADS_PER_FRAME_PER_MINUTE,
    MAX_GLOBAL_DOWNLOADS_PER_MINUTE,
  );
}

export function checkConfirmRateLimit(source?: MessageEventSource | null): boolean {
  if (source) {
    const blockedUntil = confirmCancelCooldown.get(source);
    if (blockedUntil !== undefined && Date.now() < blockedUntil) {
      return false;
    }
  }
  return checkBucket(
    confirmFrameTimestamps,
    null,
    source,
    MAX_CONFIRMS_PER_FRAME_PER_MINUTE,
    null,
  );
}

export function recordConfirmCancel(source?: MessageEventSource | null): void {
  if (!source) return;
  confirmCancelCooldown.set(source, Date.now() + CONFIRM_CANCEL_COOLDOWN_MS);
}

export function resetRateLimit(): void {
  frameTimestamps = new WeakMap<MessageEventSource, number[]>();
  globalTimestamps.length = 0;
  downloadFrameTimestamps = new WeakMap<MessageEventSource, number[]>();
  downloadGlobalTimestamps.length = 0;
  confirmFrameTimestamps = new WeakMap<MessageEventSource, number[]>();
  confirmCancelCooldown = new WeakMap<MessageEventSource, number>();
}

import { ErrorEventCode } from "@spherse/contracts";

const INSUFFICIENT_CREDITS_PATTERNS = [
  /(?:^|\b(?:http|status(?:\s+code)?)\s*)402\b/i,
  /insufficient[_\s-]?credits/i,
  /credits?\s*(have\s*been\s*)?exhausted/i,
  /quota\s*exhausted/i,
];

const MODEL_NOT_CONFIGURED_PATTERNS = [
  /model is not configured/i,
  /no model configured/i,
];

const AUTH_PATTERNS = [
  /unauthorized|forbidden/i,
  /invalid (api )?key/i,
  /\b401\b|\b403\b/,
  /authentication\s*(failed|required)/i,
  /no api key for provider/i,
  /provider is not configured/i,
];

const RUNTIME_CLOSED_PATTERNS = [
  /chat channel\b.*closed/i,
  /runtime\b.*(?:closed|not available)/i,
  /server is shutting down/i,
  /\bunknown project\b/i,
];

const SESSION_NOT_FOUND_PATTERNS = [
  /\bsession\b.*(?:not found|not active|not available)/i,
  /\bno active session\b/i,
];

const SESSION_BUSY_PATTERNS = [
  /already running/i,
  /session is busy/i,
  /already has a turn in progress/i,
];

const CONTEXT_OVERFLOW_PATTERNS = [
  /prompt is too long/i,
  /context[_\s]?length[_\s]?exceeded/i,
  /exceeds.{0,12}(the )?(model'?s )?(maximum )?context/i,
  /context.{0,6}window.{0,6}(exceed|limit|long)/i,
  /request_too_large/i,
  /exceeded model token limit/i,
  /maximum context length/i,
  /reduce the length of the messages/i,
];

const TRANSIENT_PATTERNS = [
  /rate[\s-]?limit/i,
  /too many requests/i,
  /timeout|timed[\s-]?out/i,
  /networkerror/i,
  /fetch failed/i,
  /failed to fetch/i,
  /load failed/i,
  /econnreset|econnrefused|etimedout|epipe/i,
  /und_err/i,
  /socket hang up/i,
  /overloaded/i,
  /service unavailable/i,
  /bad gateway/i,
  /gateway timeout/i,
  /(?:^|\b(?:http|status(?:\s+code)?)\s*)50[234]\b/i,
  /temporar(il)?y (unavailable|offline)/i,
  /try again/i,
];

const PERMANENT_PATTERNS = [
  /\b(ValidationError|TypeError|ReferenceError|SyntaxError|RangeError)\b/,
  /invalid (request|model)/i,
  /unsupported/i,
];

export function isSessionBusyMessage(message: string): boolean {
  return SESSION_BUSY_PATTERNS.some((re) => re.test(message));
}

export function isSessionNotFoundMessage(message: string): boolean {
  return SESSION_NOT_FOUND_PATTERNS.some((re) => re.test(message));
}

export function classifyChatErrorMessage(message: string): ErrorEventCode {
  if (!message) return ErrorEventCode.Transient;
  for (const re of INSUFFICIENT_CREDITS_PATTERNS) {
    if (re.test(message)) return ErrorEventCode.InsufficientCredits;
  }
  for (const re of MODEL_NOT_CONFIGURED_PATTERNS) {
    if (re.test(message)) return ErrorEventCode.ModelNotConfigured;
  }
  for (const re of AUTH_PATTERNS) {
    if (re.test(message)) return ErrorEventCode.Auth;
  }
  for (const re of RUNTIME_CLOSED_PATTERNS) {
    if (re.test(message)) return ErrorEventCode.RuntimeClosed;
  }
  for (const re of SESSION_NOT_FOUND_PATTERNS) {
    if (re.test(message)) return ErrorEventCode.SessionNotFound;
  }
  for (const re of SESSION_BUSY_PATTERNS) {
    if (re.test(message)) return ErrorEventCode.SessionBusy;
  }
  for (const re of CONTEXT_OVERFLOW_PATTERNS) {
    if (re.test(message)) return ErrorEventCode.Permanent;
  }
  for (const re of TRANSIENT_PATTERNS) {
    if (re.test(message)) return ErrorEventCode.Transient;
  }
  for (const re of PERMANENT_PATTERNS) {
    if (re.test(message)) return ErrorEventCode.Permanent;
  }
  return ErrorEventCode.Transient;
}

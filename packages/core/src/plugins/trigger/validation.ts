import { isValidCronExpression } from "./cron.js";

export const RESERVED_EVENT_PREFIX = "sp:";

export function isValidCron(cron: string): boolean {
  return isValidCronExpression(cron);
}

export function isReservedEventName(eventName: string): boolean {
  return eventName.startsWith(RESERVED_EVENT_PREFIX);
}

export function requiresTargetSession(
  mode: string,
  targetSessionId: string | undefined,
): boolean {
  return mode === "existing_session" && !targetSessionId;
}

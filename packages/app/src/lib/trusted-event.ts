export function isTrustedUserEvent(event: { nativeEvent: { isTrusted?: boolean } }): boolean {
  return event.nativeEvent.isTrusted === true;
}

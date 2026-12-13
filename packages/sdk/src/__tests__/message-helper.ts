export function dispatchMessage(data: unknown, source: unknown = window.parent): void {
  const event = new MessageEvent("message", { data });
  Object.defineProperty(event, "source", { value: source, configurable: true });
  window.dispatchEvent(event);
}

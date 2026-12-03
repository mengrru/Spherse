import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { SamplingParams } from "../types.js";
import type { StreamDecorator } from "../services/session/events.js";

export function createBaseStreamFn(
  models: { getChatStreamFn(sampling?: SamplingParams): StreamFn },
  sampling: SamplingParams | undefined,
): StreamFn {
  const base = models.getChatStreamFn(sampling);
  return (model, context, options) =>
    base(model, context, { ...options, maxRetries: options?.maxRetries ?? 1 });
}

export function decorateStreamFn(base: StreamFn, decorators: ReadonlyArray<StreamDecorator> = []): StreamFn {
  let fn: StreamFn = base;
  for (const decorate of decorators) {
    fn = decorate(fn);
  }
  return fn;
}

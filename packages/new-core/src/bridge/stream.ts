import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { SamplingParams } from "../types.js";
import type { StreamDecorator } from "../services/session/contributions.js";

export function composeStreamFn(
  models: { getChatStreamFn(sampling?: SamplingParams): StreamFn },
  sampling: SamplingParams | undefined,
  decorators: ReadonlyArray<StreamDecorator> = [],
): StreamFn {
  const base = models.getChatStreamFn(sampling);
  let fn: StreamFn = (model, context, options) =>
    base(model, context, { ...options, maxRetries: options?.maxRetries ?? 1 });
  for (const decorate of decorators) {
    fn = decorate(fn);
  }
  return fn;
}

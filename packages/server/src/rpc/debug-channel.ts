import { defineChannel, type RpcBusEvent } from "@spherse/rpc/registry";
import { addDebugSubscriber, removeDebugSubscriber, type DebugSubscriber } from "../lib/debug-sink.js";

function parseEnvelope(envelopeJson: string): RpcBusEvent | undefined {
  try {
    const parsed = JSON.parse(envelopeJson) as { type?: unknown; payload?: unknown };
    if (typeof parsed.type !== "string") return undefined;
    return { type: parsed.type, payload: parsed.payload ?? {} };
  } catch {
    return undefined;
  }
}

export const debugChannel = defineChannel({
  name: "rpc-debug-channel",
  channel: "debug",
  attach: (_ctx, _config, emit) => {
    const subscriber: DebugSubscriber = (envelopeJson) => {
      const event = parseEnvelope(envelopeJson);
      if (event) emit(event);
    };
    addDebugSubscriber(subscriber);
    return () => removeDebugSubscriber(subscriber);
  },
});

import type { SdkHostInfo } from "../types.js";
import { call } from "./messaging.js";

let cachedHost: SdkHostInfo | null = null;
let hostRevision = 0;
let inFlightHost: Promise<SdkHostInfo> | null = null;

export function applyHostUpdate(info: SdkHostInfo): void {
  hostRevision += 1;
  cachedHost = info;
}

export function peekHost(): SdkHostInfo | null {
  return cachedHost;
}

export function getHost(): Promise<SdkHostInfo> {
  if (inFlightHost) return inFlightHost;
  const startRevision = hostRevision;
  const request = call<SdkHostInfo>("host.get", {}).then((info) => {
    if (hostRevision === startRevision) {
      cachedHost = info;
      return info;
    }
    return cachedHost ?? info;
  });
  inFlightHost = request;
  const clear = () => {
    if (inFlightHost === request) inFlightHost = null;
  };
  request.then(clear, clear);
  return request;
}

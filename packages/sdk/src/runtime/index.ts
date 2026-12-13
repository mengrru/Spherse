import { SDK_VERSION } from "../meta.js";
import type { SpherseSdk } from "../types.js";
import { call, fire, installResponseListener } from "./messaging.js";
import {
  getRuntime,
  installRuntimeListener,
  peekRuntime,
  seedFromInjectedGlobal,
} from "./context.js";
import { getHost, peekHost } from "./host.js";
import { actions, clipboard, ui } from "./actions.js";
import { data } from "./data.js";
import { api } from "./api.js";
import { events, installEventListener } from "./events.js";
import { installFetchProxy } from "./fetch-proxy.js";

declare global {
  interface Window {
    spherse?: SpherseSdk;
    Spherse?: SpherseSdk;
    __SPHERSE_SDK__?: boolean;
  }
}

if (!window.__SPHERSE_SDK__) {
  window.__SPHERSE_SDK__ = true;

  installResponseListener();
  installRuntimeListener();
  installEventListener();
  installFetchProxy();
  seedFromInjectedGlobal();

  const spherse: SpherseSdk = {
    version: SDK_VERSION,
    call,
    fire,
    getRuntime,
    get runtime() {
      return peekRuntime();
    },
    getHost,
    get host() {
      return peekHost();
    },
    ...actions,
    clipboard,
    ui,
    data,
    api,
    events,
  };

  window.spherse = spherse;
  if (!window.Spherse) window.Spherse = spherse;
}

import { symbols, type Context } from "./cordis.js";

const hostLocaleGetters = new WeakMap<Context, () => string>();

export function setHostLocale(root: Context, getLocale?: () => string): void {
  const key = root[symbols.root];
  if (getLocale) {
    hostLocaleGetters.set(key, getLocale);
  } else {
    hostLocaleGetters.delete(key);
  }
}

export function localeOf(ctx: Context): string | undefined {
  const getter = hostLocaleGetters.get(ctx[symbols.root]);
  if (!getter) return undefined;
  const value = getter();
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export const FIBER_STATE = ["PENDING", "LOADING", "ACTIVE", "FAILED", "DISPOSED", "UNLOADING"] as const;

export const FIBER_STATE_CODE = { PENDING: 0, LOADING: 1, ACTIVE: 2, FAILED: 3, DISPOSED: 4, UNLOADING: 5 } as const;

export type FiberStateName = (typeof FIBER_STATE)[number];

export function fiberStateName(state: number): string {
  return FIBER_STATE[state] ?? "UNKNOWN";
}

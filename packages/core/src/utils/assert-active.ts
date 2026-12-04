import { FIBER_STATE_CODE, fiberStateName, type Fiber } from "../cordis.js";

export function assertActive(fiber: Fiber): void {
  if (fiber.state === FIBER_STATE_CODE.ACTIVE) return;
  const waiting = Object.keys(fiber.inject).filter((name) => fiber.ctx.get(name, true) === undefined);
  const detail =
    fiber.state === FIBER_STATE_CODE.PENDING && waiting.length > 0
      ? `; it is waiting for injected services: ${waiting.join(", ")}`
      : "";
  throw new Error(
    `component "${fiber.name}" is not ACTIVE after await (state=${fiberStateName(fiber.state)})${detail}`,
  );
}

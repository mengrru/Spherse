import { type Logger, createSilentLogger } from "../../logger.js";

const POLL_INTERVAL_MS = 10 * 60 * 1000;

export class TimerService {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private logger: Logger;

  constructor(
    private onTick: () => void,
    logger?: Logger,
  ) {
    this.logger = logger ?? createSilentLogger();
  }

  start(): void {
    const now = Date.now();
    const msToNext = POLL_INTERVAL_MS - (now % POLL_INTERVAL_MS);
    this.scheduleNext(msToNext);
  }

  private scheduleNext(delay: number): void {
    this.timer = setTimeout(() => {
      this.onTick();
      this.scheduleNext(POLL_INTERVAL_MS);
    }, delay);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.logger.info("timer service stopped");
  }
}

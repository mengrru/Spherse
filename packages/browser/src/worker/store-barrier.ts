export type StoreWaitOutcome = "ready" | "timeout";

interface TrackedLoads {
  readonly loads: Set<Promise<unknown>>;
  readonly deadline: number;
}

export class StoreLoadTracker {
  private readonly tracked = new Map<string, TrackedLoads>();
  private readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    this.timeoutMs = timeoutMs;
  }

  track(dirName: string, promise: Promise<unknown>): void {
    let entry = this.tracked.get(dirName);
    if (!entry) {
      entry = { loads: new Set<Promise<unknown>>(), deadline: Date.now() + this.timeoutMs };
      this.tracked.set(dirName, entry);
    }
    const tracked = entry;
    tracked.loads.add(promise);
    const release = (): void => {
      tracked.loads.delete(promise);
      if (tracked.loads.size === 0 && this.tracked.get(dirName) === tracked) {
        this.tracked.delete(dirName);
      }
    };
    promise.then(release, release);
  }

  forget(dirName: string): void {
    this.tracked.delete(dirName);
  }

  async wait(dirName: string, maxWaitMs: number = this.timeoutMs): Promise<StoreWaitOutcome> {
    const callUntil = Date.now() + maxWaitMs;
    let yielded = false;
    for (;;) {
      const entry = this.tracked.get(dirName);
      if (!entry) return "ready";
      const remaining = Math.min(entry.deadline, callUntil) - Date.now();
      if (remaining <= 0) {
        if (yielded) return "timeout";
        yielded = true;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        continue;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expiring = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, remaining);
      });
      try {
        await Promise.race([Promise.all([...entry.loads]).then(() => undefined), expiring]);
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

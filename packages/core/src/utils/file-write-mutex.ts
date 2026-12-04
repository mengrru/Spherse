export class FileWriteMutex {
  private queues: Map<string, Promise<void>> = new Map();

  async run<T>(relativePath: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(relativePath) ?? Promise.resolve();
    let resolve!: () => void;
    const next = new Promise<void>((r) => {
      resolve = r;
    });
    this.queues.set(relativePath, next);

    try {
      await prev;
      return await fn();
    } finally {
      resolve();
      if (this.queues.get(relativePath) === next) {
        this.queues.delete(relativePath);
      }
    }
  }
}

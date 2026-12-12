const OPFS_LOCK_RETRY_DELAYS_MS = [20, 40, 80, 160, 320] as const;

export function isOpfsLockError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === "NoModificationAllowedError";
}

export async function retryOnOpfsLock<T>(
  fn: () => Promise<T>,
  delaysMs: readonly number[] = OPFS_LOCK_RETRY_DELAYS_MS,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (!isOpfsLockError(err) || attempt >= delaysMs.length) {
        throw err;
      }
      const delay = delaysMs[attempt++];
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

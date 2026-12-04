export function disposeAll(disposers: ReadonlyArray<() => void>): () => void {
  return () => {
    for (const dispose of disposers) dispose();
  };
}

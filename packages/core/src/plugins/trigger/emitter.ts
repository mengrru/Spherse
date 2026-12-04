export type Listener<T> = (payload: T) => void;

export class Emitter<Event extends string, Payload> {
  private readonly listeners = new Map<Event, Set<Listener<Payload>>>();

  on(event: Event, listener: Listener<Payload>): () => void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener);
    this.listeners.set(event, set);
    return () => this.off(event, listener);
  }

  off(event: Event, listener: Listener<Payload>): void {
    this.listeners.get(event)?.delete(listener);
  }

  once(event: Event, listener: Listener<Payload>): () => void {
    const dispose = this.on(event, (payload) => {
      dispose();
      listener(payload);
    });
    return dispose;
  }

  protected publish(event: Event, payload: Payload): boolean {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return false;
    for (const listener of [...set]) {
      listener(payload);
    }
    return true;
  }

  protected removeAllListeners(event?: Event): void {
    if (event === undefined) this.listeners.clear();
    else this.listeners.delete(event);
  }
}

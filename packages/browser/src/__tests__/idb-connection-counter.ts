export function installIdbConnectionCounter(): (name: string) => number {
  const opened = new Map<string, number>();
  const closed = new Map<string, number>();
  const realOpen = IDBFactory.prototype.open;
  const realClose = IDBDatabase.prototype.close;
  IDBFactory.prototype.open = function (this: IDBFactory, name: string, version?: number): IDBOpenDBRequest {
    const request = realOpen.call(this, name, version);
    request.addEventListener("success", () => {
      opened.set(name, (opened.get(name) ?? 0) + 1);
    });
    return request;
  };
  IDBDatabase.prototype.close = function (this: IDBDatabase): void {
    closed.set(this.name, (closed.get(this.name) ?? 0) + 1);
    realClose.call(this);
  };
  return (name: string): number => (opened.get(name) ?? 0) - (closed.get(name) ?? 0);
}

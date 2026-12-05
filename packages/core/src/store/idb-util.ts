export const IDB_BLOCKED_TIMEOUT_MS = 3_000;

export interface OpenDatabaseOptions {
  blockedTimeoutMs?: number;
  onBlocked?(): void;
}

export interface DeleteDatabaseOptions {
  blockedTimeoutMs?: number;
}

function blockedError(name: string, action: "open" | "delete"): Error {
  return new Error(
    `IndexedDB ${action} of "${name}" is blocked by a connection on an older version; close the page that keeps it open and retry`,
  );
}

export function supersededError(name: string): Error {
  return new Error(
    `IndexedDB "${name}" was upgraded or deleted by another connection; this store refuses writes until the page reloads`,
  );
}

export function closeOnVersionChange(db: IDBDatabase, onClosed?: (event: IDBVersionChangeEvent) => void): void {
  db.onversionchange = (event) => {
    db.close();
    onClosed?.(event);
  };
}

export function requestAsPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function openDatabase(
  name: string,
  version: number,
  upgrade: (db: IDBDatabase) => void,
  options: OpenDatabaseOptions = {},
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let blockTimer: ReturnType<typeof setTimeout> | undefined;
    const request = indexedDB.open(name, version);
    request.onupgradeneeded = () => {
      clearTimeout(blockTimer);
      blockTimer = undefined;
      upgrade(request.result);
    };
    request.onblocked = () => {
      blockTimer ??= setTimeout(() => {
        settled = true;
        reject(blockedError(name, "open"));
      }, options.blockedTimeoutMs ?? IDB_BLOCKED_TIMEOUT_MS);
      options.onBlocked?.();
    };
    request.onerror = () => {
      clearTimeout(blockTimer);
      if (settled) return;
      settled = true;
      reject(request.error);
    };
    request.onsuccess = () => {
      clearTimeout(blockTimer);
      const db = request.result;
      closeOnVersionChange(db);
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      resolve(db);
    };
  });
}

export function deleteDatabase(name: string, options: DeleteDatabaseOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let blockTimer: ReturnType<typeof setTimeout> | undefined;
    const request = indexedDB.deleteDatabase(name);
    request.onblocked = () => {
      blockTimer ??= setTimeout(() => {
        settled = true;
        reject(blockedError(name, "delete"));
      }, options.blockedTimeoutMs ?? IDB_BLOCKED_TIMEOUT_MS);
    };
    request.onsuccess = () => {
      clearTimeout(blockTimer);
      if (settled) return;
      settled = true;
      resolve();
    };
    request.onerror = () => {
      clearTimeout(blockTimer);
      if (settled) return;
      settled = true;
      reject(request.error);
    };
  });
}

import { OpfsFsPort } from "../../store/opfs-fs-port.js";
import type { ProjectStorageOptions } from "../../store/storage-port.js";

export interface BrowserStorage {
  readonly storage: ProjectStorageOptions;
  ready(): Promise<void>;
  destroy(): Promise<void>;
}

export async function createBrowserStorage(rootName: string): Promise<BrowserStorage> {
  const fsPort = await OpfsFsPort.open(rootName);
  return {
    storage: { fsPort },
    ready: async () => undefined,
    destroy: () => fsPort.destroy(),
  };
}

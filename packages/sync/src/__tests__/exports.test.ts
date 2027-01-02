import { describe, expect, it } from "vitest";
import * as syncExports from "../index.js";

describe("@spherse/sync public exports", () => {
  it("exposes only the intended runtime surface", () => {
    expect(Object.keys(syncExports).sort()).toEqual([
      "CloudSyncHttpError",
      "DEFAULT_MAX_FILE_BYTES",
      "FileMergerRegistry",
      "SpaceSyncEngine",
      "classifySyncPath",
      "createHttpCloudSyncClient",
      "memoryEntriesMerger",
      "normalizeSyncRelPath",
    ]);
  });
});

import { describe, expect, it } from "vitest";
import type { SyncBaseline } from "@spherse/sync";
import { MemoryFsPort } from "@spherse/sync/testing";
import { deleteOpfsSyncState, OpfsSyncStateStore } from "../worker/opfs-sync-state-store.js";

function makeBaseline(generation: number, rev: number): SyncBaseline {
  return {
    version: 1,
    generation,
    cloudSpaceId: "11111111-1111-4111-8111-111111111111",
    cloudSpaceName: "Test Space",
    deviceId: "dev-a",
    role: "owner",
    lastSyncedRevision: rev,
    files: {
      "notes.md": { sha256: "a".repeat(64), size: 12, revision: rev },
    },
    inProgressPulls: {},
    pendingConflicts: [],
    skippedOversized: [],
  };
}

describe("OpfsSyncStateStore dual-slot A/B persistence", () => {
  it("alternates slots and recovers cleanly when the newer slot has a torn/corrupt write", async () => {
    const fsPort = new MemoryFsPort({ atomicRename: false });
    const opts = { getRootPort: async () => fsPort, scope: "" };
    const store = new OpfsSyncStateStore("my-space", opts);

    expect(await store.load()).toBeNull();

    await store.save(makeBaseline(1, 1));
    expect(await fsPort.stat("spherse-sync/my-space.a.json")).not.toBeNull();
    expect(await fsPort.stat("spherse-sync/my-space.b.json")).toBeNull();

    await store.save(makeBaseline(2, 2));
    expect(await fsPort.stat("spherse-sync/my-space.b.json")).not.toBeNull();

    await store.save(makeBaseline(3, 3));
    const fresh1 = new OpfsSyncStateStore("my-space", opts);
    expect((await fresh1.load())?.generation).toBe(3);

    await fsPort.writeFile("spherse-sync/my-space.a.json", '{"version":1,"generation":3,"truncated');
    const fresh2 = new OpfsSyncStateStore("my-space", opts);
    const recovered = await fresh2.load();
    expect(recovered?.generation).toBe(2);
    expect(recovered?.lastSyncedRevision).toBe(2);

    await fresh2.save(makeBaseline(4, 4));
    expect(JSON.parse(await fsPort.readFile("spherse-sync/my-space.a.json"))).toMatchObject({
      generation: 4,
    });

    await deleteOpfsSyncState("my-space", opts);
    expect(await fsPort.stat("spherse-sync/my-space.a.json")).toBeNull();
    expect(await fsPort.stat("spherse-sync/my-space.b.json")).toBeNull();
  });

  it("rejects unsafe dirNames, serializes concurrent save/clear, enforces monotonic generation across rebind, and ignores invalid JSON shapes", async () => {
    const fsPort = new MemoryFsPort({ atomicRename: false });
    const opts = { getRootPort: async () => fsPort, scope: "" };

    for (const bad of ["", ".", "..", "../escape", "a/b", "a\\b"]) {
      expect(() => new OpfsSyncStateStore(bad, opts)).toThrow(/Invalid sync state dirName/);
      await expect(deleteOpfsSyncState(bad, opts)).rejects.toThrow(/Invalid sync state dirName/);
    }

    const store = new OpfsSyncStateStore("safe-space", opts);
    await Promise.all([
      store.save(makeBaseline(1, 1)),
      store.save(makeBaseline(2, 2)),
      store.save(makeBaseline(3, 3)),
    ]);
    const afterConcurrent = await new OpfsSyncStateStore("safe-space", opts).load();
    expect(afterConcurrent?.generation).toBe(3);

    const rebindBaseline: SyncBaseline = {
      ...makeBaseline(1, 0),
      cloudSpaceId: "22222222-2222-4222-8222-222222222222",
      cloudSpaceName: "Rebound Space",
    };
    await store.save(rebindBaseline);
    const afterRebind = await new OpfsSyncStateStore("safe-space", opts).load();
    expect(afterRebind?.cloudSpaceId).toBe("22222222-2222-4222-8222-222222222222");
    expect(afterRebind?.generation).toBe(4);

    await store.clear();
    expect(await new OpfsSyncStateStore("safe-space", opts).load()).toBeNull();

    await fsPort.writeFile(
      "spherse-sync/safe-space.a.json",
      JSON.stringify({ ...makeBaseline(5, 1), cloudSpaceName: "" }),
    );
    await fsPort.writeFile(
      "spherse-sync/safe-space.b.json",
      JSON.stringify({ ...makeBaseline(6, 1), files: [] }),
    );
    expect(await new OpfsSyncStateStore("safe-space", opts).load()).toBeNull();
  });
});

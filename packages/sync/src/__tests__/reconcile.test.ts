import { describe, expect, it } from "vitest";
import {
  planThreeWaySync,
  type LocalFileSnapshot,
  type RemoteFileSnapshot,
} from "../reconcile.js";

const loc = (path: string, sha256: string): LocalFileSnapshot => ({
  path,
  sha256,
  size: 10,
  mtime: 1000,
  rawSize: 10,
});

const rem = (path: string, sha256: string, revision = 2): RemoteFileSnapshot => ({
  path,
  sha256,
  size: 10,
  revision,
});

describe("planThreeWaySync truth table", () => {
  it("handles all 15 baseline/local/remote combinations accurately", () => {
    const actions = planThreeWaySync({
      role: "owner",
      inProgressPulls: {},
      baseline: {
        "1-same.md": { sha256: "X", size: 10, revision: 1 },
        "3-remote-mod.md": { sha256: "X", size: 10, revision: 1 },
        "4-remote-del.md": { sha256: "X", size: 10, revision: 1 },
        "6-local-mod.md": { sha256: "X", size: 10, revision: 1 },
        "7-local-del.md": { sha256: "X", size: 10, revision: 1 },
        "9-both-same.md": { sha256: "X", size: 10, revision: 1 },
        "10-both-del.md": { sha256: "X", size: 10, revision: 1 },
        "12-mod-mod.md": { sha256: "X", size: 10, revision: 1 },
        "14-mod-del.md": { sha256: "X", size: 10, revision: 1 },
        "15-del-mod.md": { sha256: "X", size: 10, revision: 1 },
      },
      local: new Map([
        ["1-same.md", loc("1-same.md", "X")],
        ["3-remote-mod.md", loc("3-remote-mod.md", "X")],
        ["4-remote-del.md", loc("4-remote-del.md", "X")],
        ["6-local-mod.md", loc("6-local-mod.md", "Y")],
        ["8-local-new.md", loc("8-local-new.md", "Y")],
        ["9-both-same.md", loc("9-both-same.md", "Y")],
        ["11-both-new-same.md", loc("11-both-new-same.md", "Y")],
        ["12-mod-mod.md", loc("12-mod-mod.md", "Y")],
        ["13-add-add.md", loc("13-add-add.md", "Y")],
        ["14-mod-del.md", loc("14-mod-del.md", "Y")],
      ]),
      remote: new Map([
        ["1-same.md", rem("1-same.md", "X", 1)],
        ["3-remote-mod.md", rem("3-remote-mod.md", "Y", 2)],
        ["5-remote-new.md", rem("5-remote-new.md", "Y", 2)],
        ["6-local-mod.md", rem("6-local-mod.md", "X", 1)],
        ["7-local-del.md", rem("7-local-del.md", "X", 1)],
        ["9-both-same.md", rem("9-both-same.md", "Y", 2)],
        ["11-both-new-same.md", rem("11-both-new-same.md", "Y", 2)],
        ["12-mod-mod.md", rem("12-mod-mod.md", "Z", 2)],
        ["13-add-add.md", rem("13-add-add.md", "Z", 2)],
        ["15-del-mod.md", rem("15-del-mod.md", "Z", 2)],
      ]),
    });

    const byPath = new Map(actions.map((a) => [a.path, a.kind]));
    expect(byPath.has("1-same.md")).toBe(false);
    expect(byPath.get("3-remote-mod.md")).toBe("pull_write");
    expect(byPath.get("4-remote-del.md")).toBe("pull_delete");
    expect(byPath.get("5-remote-new.md")).toBe("pull_write");
    expect(byPath.get("6-local-mod.md")).toBe("push_upsert");
    expect(byPath.get("7-local-del.md")).toBe("push_delete");
    expect(byPath.get("8-local-new.md")).toBe("push_upsert");
    expect(byPath.get("9-both-same.md")).toBe("converge");
    expect(byPath.get("10-both-del.md")).toBe("converge");
    expect(byPath.get("11-both-new-same.md")).toBe("converge");
    expect(byPath.get("12-mod-mod.md")).toBe("conflict");
    expect(byPath.get("13-add-add.md")).toBe("conflict");
    expect(byPath.get("14-mod-del.md")).toBe("push_upsert");
    expect(byPath.get("15-del-mod.md")).toBe("pull_write");
  });

  it("recovers interrupted pulls instead of pushing torn/0-byte local files", () => {
    const actions = planThreeWaySync({
      role: "owner",
      inProgressPulls: { "a.md": "REMOTE_SHA" },
      baseline: { "a.md": { sha256: "OLD_SHA", size: 10, revision: 1 } },
      local: new Map([["a.md", loc("a.md", "ZERO_BYTE_SHA")]]),
      remote: new Map([["a.md", rem("a.md", "REMOTE_SHA", 2)]]),
    });
    expect(actions).toEqual([
      { kind: "pull_write", path: "a.md", remote: rem("a.md", "REMOTE_SHA", 2) },
    ]);

    const deletedRemoteActions = planThreeWaySync({
      role: "owner",
      inProgressPulls: { "gone.md": "OLD_REMOTE_SHA" },
      baseline: { "gone.md": { sha256: "OLD_SHA", size: 10, revision: 1 } },
      local: new Map([["gone.md", loc("gone.md", "ZERO_BYTE_SHA")]]),
      remote: new Map(),
    });
    expect(deletedRemoteActions).toEqual([
      { kind: "pull_delete", path: "gone.md", expectedLocalSha: "ZERO_BYTE_SHA" },
    ]);

    const skippedActions = planThreeWaySync({
      role: "owner",
      inProgressPulls: {},
      skippedPaths: new Set(["huge.bin"]),
      baseline: { "huge.bin": { sha256: "OLD_SHA", size: 10, revision: 1 } },
      local: new Map(),
      remote: new Map([["huge.bin", rem("huge.bin", "OLD_SHA", 1)]]),
    });
    expect(skippedActions).toEqual([]);
  });

  it("enforces read-only behavior for viewer role", () => {
    const actions = planThreeWaySync({
      role: "viewer",
      inProgressPulls: {},
      baseline: { "keep.md": { sha256: "X", size: 10, revision: 1 } },
      local: new Map([
        ["keep.md", loc("keep.md", "LOCAL_EDIT")],
        ["local-only.md", loc("local-only.md", "Y")],
      ]),
      remote: new Map([
        ["keep.md", rem("keep.md", "X", 1)],
        ["remote-new.md", rem("remote-new.md", "Z", 2)],
      ]),
    });
    expect(actions.map((a) => `${a.path}:${a.kind}`)).toEqual(["remote-new.md:pull_write"]);
  });
});

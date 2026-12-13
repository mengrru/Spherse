import { describe, expect, it } from "vitest";
import { resolveSdkBuildAction } from "../../scripts/build.mjs";

describe("sdk build script Turbo guards", () => {
  it("skips rewriting during Turbo pretest when outputs already exist", () => {
    expect(
      resolveSdkBuildAction({
        env: { TURBO_HASH: "abc", npm_lifecycle_event: "pretest" },
        outputsExist: true,
        outputsUpToDate: false,
      }),
    ).toBe("skip-turbo-pretest");

    expect(
      resolveSdkBuildAction({
        env: { TURBO_HASH: "abc", npm_lifecycle_event: "pretest" },
        outputsExist: false,
        outputsUpToDate: false,
      }),
    ).toBe("run");
  });

  it("forces rebuild on Turbo cache-miss build even when mtimes appear up to date", () => {
    expect(
      resolveSdkBuildAction({
        env: { TURBO_HASH: "abc", npm_lifecycle_event: "build" },
        outputsExist: true,
        outputsUpToDate: true,
      }),
    ).toBe("run-turbo-build");
  });

  it("preserves mtime shortcut for dev and non-Turbo runs", () => {
    expect(
      resolveSdkBuildAction({
        env: { TURBO_HASH: "abc", npm_lifecycle_event: "dev" },
        outputsExist: true,
        outputsUpToDate: true,
      }),
    ).toBe("skip-up-to-date");

    expect(
      resolveSdkBuildAction({
        env: { npm_lifecycle_event: "build" },
        outputsExist: true,
        outputsUpToDate: true,
      }),
    ).toBe("skip-up-to-date");

    expect(
      resolveSdkBuildAction({
        env: { npm_lifecycle_event: "build" },
        outputsExist: true,
        outputsUpToDate: false,
      }),
    ).toBe("run");
  });
});

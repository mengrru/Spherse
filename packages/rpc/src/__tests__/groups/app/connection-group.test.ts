import { afterEach, describe, expect, it, vi } from "vitest";
import { API_VERSION, type RpcProjectInfo, SERVER_VERSION } from "../../../context.js";
import { connectionGroup, type ConnectionGroupConfig } from "../../../methods/connection-group.js";
import { appHarnessPool } from "./app-test-support.js";

const alpha = { id: "p1", name: "alpha", rootPath: "/tmp/alpha", lastOpened: "2026-01-02T00:00:00.000Z" };
const beta = { id: "p2", name: "beta", rootPath: "/tmp/beta" };

function fixture(
  projects: RpcProjectInfo[] = [alpha, beta],
  config: Pick<ConnectionGroupConfig, "authRequired" | "appVersion"> = { authRequired: false, appVersion: "9.9.9" },
) {
  const listProjects = vi.fn(() => [...projects]);
  return { listProjects, options: { groups: [connectionGroup], config: { ...config, listProjects } } };
}

describe("rpc-connection group", () => {
  const pool = appHarnessPool();
  afterEach(() => pool.disposeAll());

  it("is a required group without inject, configured with authRequired, appVersion and listProjects", () => {
    expect(connectionGroup.name).toBe("rpc-connection");
    expect(connectionGroup.inject).toBeUndefined();
    expect(connectionGroup.optional).toBe(false);
    expect([...connectionGroup.methodSchemas.keys()]).toEqual([
      "connection.info",
      "connection.projects",
      "connection.projectInfo",
    ]);
  });

  it("connection.info reports the package versions with the configured auth flag and app version", async () => {
    const harness = await pool.create(fixture().options);

    expect(await harness.call("connection.info", {})).toEqual({
      type: "result",
      id: 1,
      ok: true,
      data: { serverVersion: SERVER_VERSION, authRequired: false, apiVersion: API_VERSION, appVersion: "9.9.9" },
    });
  });

  it("connection.info accepts a call without params", async () => {
    const harness = await pool.create(fixture().options);

    expect(await harness.call("connection.info")).toMatchObject({ ok: true, data: { serverVersion: SERVER_VERSION } });
  });

  it("connection.info reports authRequired and a null appVersion", async () => {
    const harness = await pool.create(fixture([alpha], { authRequired: true, appVersion: null }).options);

    expect(await harness.call("connection.info")).toMatchObject({
      ok: true,
      data: { authRequired: true, appVersion: null },
    });
  });

  it("connection.projects maps the listed projects to id, name and lastOpened", async () => {
    const { options, listProjects } = fixture();
    const harness = await pool.create(options);

    expect(await harness.call("connection.projects")).toEqual({
      type: "result",
      id: 1,
      ok: true,
      data: [
        { id: "p1", name: "alpha", lastOpened: "2026-01-02T00:00:00.000Z" },
        { id: "p2", name: "beta" },
      ],
    });
    expect(listProjects.mock.calls).toEqual([[]]);
  });

  it("connection.projects reads the live list on every call", async () => {
    let projects: RpcProjectInfo[] = [alpha];
    const harness = await pool.create({
      groups: [connectionGroup],
      config: { authRequired: false, appVersion: null, listProjects: () => [...projects] },
    });

    expect(await harness.call("connection.projects")).toMatchObject({ ok: true, data: [{ id: "p1" }] });

    projects = [beta, alpha];
    expect(await harness.call("connection.projects")).toMatchObject({
      ok: true,
      data: [{ id: "p2", name: "beta" }, { id: "p1", name: "alpha" }],
    });
  });

  it("connection.projects returns an empty list when the host has no projects", async () => {
    const harness = await pool.create(fixture([]).options);

    expect(await harness.call("connection.projects")).toEqual({ type: "result", id: 1, ok: true, data: [] });
  });

  it("connection.projectInfo returns the matching project with its rootPath", async () => {
    const harness = await pool.create(fixture().options);

    expect(await harness.call("connection.projectInfo", { projectId: "p1" })).toEqual({
      type: "result",
      id: 1,
      ok: true,
      data: { id: "p1", name: "alpha", rootPath: "/tmp/alpha", lastOpened: "2026-01-02T00:00:00.000Z" },
    });
  });

  it("connection.projectInfo omits lastOpened when the project has none", async () => {
    const harness = await pool.create(fixture().options);

    const frame = await harness.call("connection.projectInfo", { projectId: "p2" });

    expect(frame).toMatchObject({ ok: true });
    expect(frame.data).toEqual({ id: "p2", name: "beta", rootPath: "/tmp/beta" });
    expect(Object.keys(frame.data as object)).toEqual(["id", "name", "rootPath"]);
  });

  it("connection.projectInfo rejects an unknown project with 100", async () => {
    const harness = await pool.create(fixture().options);

    expect(await harness.call("connection.projectInfo", { projectId: "nope" })).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: { code: 100, message: "Unknown project" },
    });
  });

  it.each([undefined, { projectId: 7 }, {}])(
    "connection.projectInfo rejects invalid params %j at the schema layer",
    async (params) => {
      const { options, listProjects } = fixture();
      const harness = await pool.create(options);

      expect(await harness.call("connection.projectInfo", params)).toEqual({
        type: "result",
        id: 1,
        ok: false,
        error: { code: -32602, message: "Invalid params for connection.projectInfo" },
      });
      expect(listProjects).not.toHaveBeenCalled();
    },
  );

  it("keeps the code and message of an error thrown by the project source", async () => {
    const failure = new Error("registry unavailable");
    const harness = await pool.create({
      groups: [connectionGroup],
      config: {
        authRequired: false,
        appVersion: null,
        listProjects: () => {
          throw failure;
        },
      },
    });

    expect(await harness.call("connection.projects")).toEqual({
      type: "result",
      id: 1,
      ok: false,
      error: { code: -32603, message: "registry unavailable" },
    });
  });

  it("routes connection.projectInfo at the app tier even though it carries a projectId", async () => {
    const harness = await pool.create(fixture().options);

    await harness.call("connection.projectInfo", { projectId: "p1" });
    await harness.call("connection.projectInfo", { projectId: "nope" });

    expect(harness.resolved).toEqual([]);
  });
});

import { afterEach, describe, expect, it } from "vitest";
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type InjectOptions,
  type LightMyRequestResponse,
} from "fastify";
import pino from "pino";
import { createAgentHost } from "@spherse/core";
import { RpcAppError } from "@spherse/rpc/host";
import { createModelSettingsPort } from "@spherse/rpc/model-settings";
import { attachAppRpc, projectMethodIndex } from "@spherse/rpc/registry";
import { registerRpcDebugGateway } from "../rpc/debug-gateway.js";
import { createMultiProjectServer, type MultiProjectServer } from "../index.js";
import { createNodeModelSettingsStore } from "../model-settings.js";
import { appRpcChannels, appRpcGroups, projectRpcGroups } from "../rpc/groups.js";
const silentLogger = pino({ level: "silent" });

async function buildApp(): Promise<{ app: FastifyInstance; dispose: () => Promise<void> }> {
  const fastify = Fastify({ loggerInstance: silentLogger as FastifyBaseLogger });
  const host = await createAgentHost();
  const appRpc = await attachAppRpc(host.ctx, {
    groups: appRpcGroups,
    channels: appRpcChannels,
    config: {
      authRequired: false,
      appVersion: null,
      listProjects: () => [],
      modelSettings: createModelSettingsPort({ store: createNodeModelSettingsStore(), models: host.models }),
      listMarketplace: async () => {
        throw new Error("marketplace is not available in the debug gateway test");
      },
      projectMarketplace: {
        getManifest: async () => {
          throw new Error("marketplace is not available in the debug gateway test");
        },
        downloadZip: async () => {
          throw new Error("marketplace is not available in the debug gateway test");
        },
      },
      promptMarketplace: {
        getPrompts: async () => {
          throw new Error("marketplace is not available in the debug gateway test");
        },
      },
    },
  });
  registerRpcDebugGateway(
    fastify,
    {
      appMethods: appRpc.methods,
      projectMethods: projectMethodIndex(projectRpcGroups),
      resolveProject(projectId: string) {
        throw new RpcAppError(100, `Unknown project: ${projectId}`);
      },
    },
    fastify.log,
  );
  return { app: fastify, dispose: () => host.dispose() };
}

async function call(app: FastifyInstance, body: unknown): Promise<LightMyRequestResponse> {
  return app.inject({ method: "POST", url: "/api/rpc-debug", payload: body as object });
}

describe("rpc debug gateway", () => {
  it("returns method data for curl-style calls", async () => {
    const { app, dispose } = await buildApp();
    const res = await call(app, { method: "connection.info", params: {} });
    expect(res.statusCode).toBe(200);
    const data = res.json() as { authRequired: boolean; apiVersion: string };
    expect(data.authRequired).toBe(false);
    expect(data.apiVersion).toBe("1");
    await app.close();
    await dispose();
  });

  it("maps rpc errors to 400 with code", async () => {
    const { app, dispose } = await buildApp();
    const res = await call(app, { method: "agents.list", params: { projectId: "missing" } });
    expect(res.statusCode).toBe(400);
    const data = res.json() as { code: number; error: string };
    expect(data.code).toBe(100);
    expect(data.error).toContain("Unknown project");
    await app.close();
    await dispose();
  });

  it("rejects malformed bodies", async () => {
    const { app, dispose } = await buildApp();
    const res = await call(app, {});
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toContain("method");
    await app.close();
    await dispose();
  });

  it("reports unknown methods as invalid params", async () => {
    const { app, dispose } = await buildApp();
    const res = await call(app, { method: "nope.nope", params: {} });
    expect(res.statusCode).toBe(400);
    await app.close();
    await dispose();
  });
});

describe("rpc debug gateway registration (createMultiProjectServer)", () => {
  let server: MultiProjectServer | undefined;
  const gatewayCall: InjectOptions = {
    method: "POST",
    url: "/api/rpc-debug",
    payload: { method: "connection.info", params: {} },
  };

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it("does not register /api/rpc-debug unless rpcDebug is enabled", async () => {
    server = await createMultiProjectServer({ port: 0 });
    const res = await server.fastify.inject(gatewayCall);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Route not found" });
  });

  it("registers /api/rpc-debug when rpcDebug: true", async () => {
    server = await createMultiProjectServer({ port: 0, rpcDebug: true });
    const res = await server.fastify.inject(gatewayCall);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ apiVersion: "1", authRequired: false });
  });

  it("keeps the gateway behind the auth hook when an access token is configured", async () => {
    server = await createMultiProjectServer({ port: 0, rpcDebug: true, auth: { accessToken: "gateway-token" } });
    const anonymous = await server.fastify.inject(gatewayCall);
    expect(anonymous.statusCode).toBe(401);

    const authorized = await server.fastify.inject({
      ...gatewayCall,
      headers: { authorization: "Bearer gateway-token" },
    });
    expect(authorized.statusCode).toBe(200);
    expect(authorized.json()).toMatchObject({ authRequired: true });
  });
});

import type { FastifyInstance } from "fastify";
import { schemas } from "@spherse/contracts";
import { getAppVersion } from "../server-info.js";
import { SERVER_VERSION, API_VERSION } from "@spherse/rpc/host";

export interface ConnectionRouteOptions {
  authRequired: boolean;
}

export function registerConnectionRoutes(
  fastify: FastifyInstance,
  options: ConnectionRouteOptions,
): void {
  fastify.get("/api/connection/info", {
    schema: { response: { 200: schemas.connectionInfoResponse } },
    async handler() {
      return {
        serverVersion: SERVER_VERSION,
        authRequired: options.authRequired,
        apiVersion: API_VERSION,
        appVersion: getAppVersion() ?? null,
      };
    },
  });
}

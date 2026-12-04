import { Type } from "@sinclair/typebox";
import { parseContract, schemas, type ProjectMethodCapabilities } from "@spherse/contracts";
import { API_VERSION, RpcAppError, SERVER_VERSION, type RpcProjectInfo } from "../host/index.js";
import { defineAppGroup, method } from "../registry/index.js";

export interface ConnectionGroupConfig {
  authRequired: boolean;
  appVersion: string | null;
  listProjects(): RpcProjectInfo[];
  listProjectMethods(): ProjectMethodCapabilities[];
}

export const connectionGroup = defineAppGroup<ConnectionGroupConfig>({
  name: "rpc-connection",
  methods: {
    "connection.info": method(Type.Object({}), (_ctx, config) => {
      const { authRequired, appVersion } = config;
      return () =>
        parseContract(schemas.connectionInfoResponse, {
          serverVersion: SERVER_VERSION,
          authRequired,
          apiVersion: API_VERSION,
          appVersion,
        });
    }),
    "connection.projects": method(Type.Object({}), (_ctx, config) => {
      const { listProjects } = config;
      return () =>
        parseContract(
          schemas.projectListResponse,
          listProjects().map(({ id, name, lastOpened }) => ({ id, name, lastOpened })),
        );
    }),
    "connection.projectInfo": method(Type.Object({ projectId: Type.String() }), (_ctx, config) => {
      const { listProjects } = config;
      return (params) => {
        const data = listProjects().find((project) => project.id === params.projectId);
        if (!data) throw new RpcAppError(100, "Unknown project");
        const { id, name, rootPath, lastOpened } = data;
        return parseContract(schemas.projectInfoResponse, { id, name, rootPath, lastOpened });
      };
    }),
    "connection.capabilities": method(Type.Object({}), (_ctx, config) => {
      const { rpc, listProjectMethods } = config;
      return () =>
        parseContract(schemas.connectionCapabilitiesResponse, {
          app: [...rpc.methods.keys()],
          projects: listProjectMethods(),
        });
    }),
  },
});

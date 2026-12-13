import { call } from "./messaging.js";

type Params = Record<string, unknown>;

function apiCall(op: string, args: Params = {}): Promise<unknown> {
  return call("api.call", { op, args });
}

export const api = {
  call: apiCall,
  agents: {
    list: (): Promise<unknown> => apiCall("agents.list"),
    get: (id: string): Promise<unknown> => apiCall("agents.get", { id }),
  },
  sessions: {
    list: (agentId: string): Promise<unknown> => apiCall("sessions.list", { agentId }),
    listProject: (opts?: { perPage?: number }): Promise<unknown> =>
      apiCall("sessions.listProject", opts ? { ...opts } : {}),
    get: (agentId: string, id: string): Promise<unknown> =>
      apiCall("sessions.get", { agentId, id }),
    messages: (agentId: string, id: string): Promise<unknown> =>
      apiCall("sessions.messages", { agentId, id }),
    messagesPage: (
      agentId: string,
      id: string,
      opts?: { limit?: number; before?: number },
    ): Promise<unknown> =>
      apiCall("sessions.messagesPage", { agentId, id, ...(opts ?? {}) }),
    status: (agentId: string, id: string): Promise<unknown> =>
      apiCall("sessions.status", { agentId, id }),
    search: (q: string, opts?: { limit?: number }): Promise<unknown> =>
      apiCall("sessions.search", { q, ...(opts ?? {}) }),
  },
  content: {
    get: (filePath: string): Promise<unknown> => apiCall("content.get", { path: filePath }),
    listDir: (dirPath: string): Promise<unknown> => apiCall("content.listDir", { path: dirPath }),
    stat: (filePath: string): Promise<unknown> => apiCall("content.stat", { path: filePath }),
  },
  fileTree: (): Promise<unknown> => apiCall("fileTree"),
};

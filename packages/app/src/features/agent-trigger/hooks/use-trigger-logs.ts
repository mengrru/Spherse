import { useEffect, useState } from "react";
import type { ProjectRpcClient } from "../../../lib/rpc/typed";
import type { TriggerLogEntry } from "../../../lib/types";
import { LOG_LIMIT } from "../constants";

export function useTriggerLogs(
  rpc: ProjectRpcClient,
  agentId: string,
  active: boolean,
  triggerEventVersion: number,
): TriggerLogEntry[] {
  const [logs, setLogs] = useState<TriggerLogEntry[]>([]);
  useEffect(() => {
    if (!active) return;
    rpc.call("triggers.logs", { agentId, limit: LOG_LIMIT }).then(setLogs).catch(() => {});
  }, [rpc, agentId, active, triggerEventVersion]);
  return logs;
}

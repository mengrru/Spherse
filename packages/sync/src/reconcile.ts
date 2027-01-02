import type { CloudSpaceRole } from "@spherse/contracts";
import type { SyncBaselineFile } from "./types.js";

export interface LocalFileSnapshot {
  path: string;
  sha256: string;
  size: number;
  mtime: number;
  rawSize: number;
}

export interface RemoteFileSnapshot {
  path: string;
  sha256: string;
  size: number;
  revision: number;
}

export type ReconcileAction =
  | { kind: "converge"; path: string; remote: RemoteFileSnapshot | null }
  | { kind: "pull_write"; path: string; remote: RemoteFileSnapshot }
  | { kind: "pull_delete"; path: string; expectedLocalSha: string }
  | { kind: "push_upsert"; path: string; local: LocalFileSnapshot }
  | { kind: "push_delete"; path: string }
  | {
      kind: "conflict";
      path: string;
      local: LocalFileSnapshot;
      remote: RemoteFileSnapshot;
      base: SyncBaselineFile | null;
    };

export interface ThreeWayPlanInput {
  baseline: Readonly<Record<string, SyncBaselineFile>>;
  local: ReadonlyMap<string, LocalFileSnapshot>;
  remote: ReadonlyMap<string, RemoteFileSnapshot>;
  inProgressPulls: Readonly<Record<string, string>>;
  skippedPaths?: ReadonlySet<string>;
  role: CloudSpaceRole;
}

export function planThreeWaySync(input: ThreeWayPlanInput): ReconcileAction[] {
  const canPush = input.role === "owner" || input.role === "editor";
  const allPaths = new Set<string>();
  for (const p of Object.keys(input.baseline)) allPaths.add(p);
  for (const p of input.local.keys()) allPaths.add(p);
  for (const p of input.remote.keys()) allPaths.add(p);

  const sortedPaths = [...allPaths].sort();
  const actions: ReconcileAction[] = [];

  for (const path of sortedPaths) {
    if (input.skippedPaths?.has(path)) {
      continue;
    }
    const base = input.baseline[path] ?? null;
    const local = input.local.get(path) ?? null;
    const remote = input.remote.get(path) ?? null;

    const interruptedSha = input.inProgressPulls[path];
    if (interruptedSha !== undefined) {
      if (remote !== null) {
        if (!local || local.sha256 !== remote.sha256) {
          actions.push({ kind: "pull_write", path, remote });
          continue;
        }
        actions.push({ kind: "converge", path, remote });
        continue;
      }
      if (local !== null) {
        actions.push({ kind: "pull_delete", path, expectedLocalSha: local.sha256 });
        continue;
      }
      actions.push({ kind: "converge", path, remote: null });
      continue;
    }

    const baseSha = base?.sha256 ?? null;
    const localSha = local?.sha256 ?? null;
    const remoteSha = remote?.sha256 ?? null;

    if (localSha === remoteSha) {
      if (baseSha !== remoteSha || (remote && base && base.revision !== remote.revision)) {
        actions.push({ kind: "converge", path, remote });
      }
      continue;
    }

    const localChanged = localSha !== baseSha;
    const remoteChanged = remoteSha !== baseSha;

    if (!localChanged && remoteChanged) {
      if (remote) {
        actions.push({ kind: "pull_write", path, remote });
      } else if (local) {
        actions.push({ kind: "pull_delete", path, expectedLocalSha: local.sha256 });
      }
      continue;
    }

    if (localChanged && !remoteChanged) {
      if (!canPush) continue;
      if (local) {
        actions.push({ kind: "push_upsert", path, local });
      } else {
        actions.push({ kind: "push_delete", path });
      }
      continue;
    }

    if (local && !remote) {
      if (canPush) {
        actions.push({ kind: "push_upsert", path, local });
      }
      continue;
    }

    if (!local && remote) {
      actions.push({ kind: "pull_write", path, remote });
      continue;
    }

    if (local && remote) {
      actions.push({ kind: "conflict", path, local, remote, base });
    }
  }

  return actions;
}

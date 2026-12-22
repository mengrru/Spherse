import type { ProjectExportMode } from "@spherse/core";
import type { RpcClientFrame, RpcServerFrame } from "@spherse/contracts";
import type { OpfsPreviewResponse, ReadOpfsPreviewOptions } from "../sandbox/opfs-preview.js";

export type WorkerCtrlToWorker =
  | { readonly ch: "ctrl"; readonly kind: "ping"; readonly id: number }
  | { readonly ch: "ctrl"; readonly kind: "shutdown" };

export type WorkerCtrlFromWorker =
  | { readonly ch: "ctrl"; readonly kind: "ready" }
  | { readonly ch: "ctrl"; readonly kind: "pong"; readonly id: number }
  | { readonly ch: "ctrl"; readonly kind: "shutdown-ack" }
  | { readonly ch: "ctrl"; readonly kind: "error"; readonly message: string };

export type WorkerBinToWorker =
  | {
      readonly ch: "bin";
      readonly id: number;
      readonly op: "preview";
      readonly projectId: string;
      readonly relPath: string;
      readonly options?: ReadOpfsPreviewOptions;
    }
  | {
      readonly ch: "bin";
      readonly id: number;
      readonly op: "export-zip";
      readonly projectId: string;
      readonly mode?: ProjectExportMode;
    };

export interface WorkerBinErrorPayload {
  readonly message: string;
  readonly name?: string;
}

export type WorkerBinFromWorker =
  | {
      readonly ch: "bin";
      readonly id: number;
      readonly ok: true;
      readonly preview: OpfsPreviewResponse;
    }
  | {
      readonly ch: "bin";
      readonly id: number;
      readonly ok: true;
      readonly zip: { readonly filename: string; readonly body: ArrayBuffer };
    }
  | {
      readonly ch: "bin";
      readonly id: number;
      readonly ok: false;
      readonly error: WorkerBinErrorPayload;
    };

export interface WorkerRpcToWorker {
  readonly ch: "rpc";
  readonly frame: RpcClientFrame;
}

export interface WorkerRpcFromWorker {
  readonly ch: "rpc";
  readonly frame: string | RpcServerFrame;
}

export type WorkerEnvelopeToWorker = WorkerCtrlToWorker | WorkerBinToWorker | WorkerRpcToWorker;
export type WorkerEnvelopeFromWorker = WorkerCtrlFromWorker | WorkerBinFromWorker | WorkerRpcFromWorker;

export function isWorkerEnvelopeFromWorker(value: unknown): value is WorkerEnvelopeFromWorker {
  if (!value || typeof value !== "object") return false;
  const ch = (value as { ch?: unknown }).ch;
  return ch === "ctrl" || ch === "rpc" || ch === "bin";
}

export function isWorkerEnvelopeToWorker(value: unknown): value is WorkerEnvelopeToWorker {
  if (!value || typeof value !== "object") return false;
  const ch = (value as { ch?: unknown }).ch;
  return ch === "ctrl" || ch === "rpc" || ch === "bin";
}

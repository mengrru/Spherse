import { useEffect, useRef, useState } from "react";
import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_FILE_ATTACHMENT_BYTES } from "@spherse/contracts";
import { useI18n } from "@spherse/i18n/react";
import { toast } from "sonner";
import type { DraftAttachment, SendableAttachment } from "../types";
import { compressImage } from "../utils/compress-image";
import { formatAttachmentBytes, isCompressibleImageFile } from "../utils/attachments";
import type { ProjectRpcClient } from "../../../lib/rpc/typed";
import type { ResourceClient } from "../../../lib/rpc/resource-client";

const MAX_CONCURRENT_UPLOADS = 2;

function createDraftId(): string {
  return globalThis.crypto.randomUUID();
}

function revokeObjectUrl(url: string | undefined): void {
  if (url && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(url);
    } catch {
      void 0;
    }
  }
}

interface QueuedUploadTask {
  readonly id: string;
  readonly file: File;
  readonly kind: "image" | "file";
  readonly gen: number;
  readonly uploadRpc: ProjectRpcClient | null;
  readonly uploadResources: ResourceClient;
}

interface UseAttachmentDraftsOptions {
  sessionId: string;
  rpc: ProjectRpcClient | null;
  resources: ResourceClient | null;
}

export function useAttachmentDrafts({ sessionId, rpc, resources }: UseAttachmentDraftsOptions) {
  const { t } = useI18n();
  const maxFileBytes = resources?.maxFileAttachmentBytes ?? MAX_FILE_ATTACHMENT_BYTES;
  const [drafts, setDrafts] = useState<DraftAttachment[]>([]);
  const draftsRef = useRef<DraftAttachment[]>([]);
  const draftRpcMapRef = useRef<Map<string, ProjectRpcClient>>(new Map());
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const activeRef = useRef(true);
  const sessionGenRef = useRef(0);
  const uploadQueueRef = useRef<QueuedUploadTask[]>([]);
  const activeUploadsRef = useRef(0);
  const tRef = useRef(t);

  useEffect(() => {
    tRef.current = t;
  });

  const updateDrafts = (updater: (prev: DraftAttachment[]) => DraftAttachment[]) => {
    const next = updater(draftsRef.current);
    draftsRef.current = next;
    setDrafts(next);
  };

  useEffect(() => {
    activeRef.current = true;
    const deletedIds = deletedIdsRef.current;
    return () => {
      activeRef.current = false;
      sessionGenRef.current += 1;
      uploadQueueRef.current = [];
      const pending = draftsRef.current;
      draftsRef.current = [];
      const rpcMap = draftRpcMapRef.current;
      draftRpcMapRef.current = new Map();
      deletedIds.clear();
      for (const item of pending) {
        revokeObjectUrl(item.localPreviewUrl);
        if (item.path) {
          const itemRpc = rpcMap.get(item.id);
          if (itemRpc) {
            void itemRpc.call("attachments.delete", { path: item.path }).catch(() => {});
          }
        }
      }
    };
  }, [sessionId]);

  const prevSessionIdRef = useRef(sessionId);
  useEffect(() => {
    if (prevSessionIdRef.current === sessionId) return;
    prevSessionIdRef.current = sessionId;
    setDrafts([]);
  }, [sessionId]);

  function pumpUploadQueue() {
    while (
      activeUploadsRef.current < MAX_CONCURRENT_UPLOADS &&
      uploadQueueRef.current.length > 0
    ) {
      const task = uploadQueueRef.current.shift()!;
      if (
        !activeRef.current ||
        sessionGenRef.current !== task.gen ||
        deletedIdsRef.current.has(task.id)
      ) {
        continue;
      }
      activeUploadsRef.current += 1;
      void (async () => {
        try {
          if (task.kind === "image") {
            const { blob, width, height, mimeType: compressedMime } = await compressImage(task.file);
            if (
              !activeRef.current ||
              sessionGenRef.current !== task.gen ||
              deletedIdsRef.current.has(task.id)
            ) {
              return;
            }
            updateDrafts((prev) =>
              prev.map((d) => (d.id === task.id ? { ...d, status: "uploading" } : d)),
            );
            const res = await task.uploadResources.uploadAttachment(blob, {
              kind: "image",
              width,
              height,
            });
            if (
              !activeRef.current ||
              sessionGenRef.current !== task.gen ||
              deletedIdsRef.current.has(task.id)
            ) {
              void task.uploadRpc?.call("attachments.delete", { path: res.path }).catch(() => {});
              return;
            }
            if (task.uploadRpc) draftRpcMapRef.current.set(task.id, task.uploadRpc);
            updateDrafts((prev) =>
              prev.map((d) => {
                if (d.id !== task.id) return d;
                revokeObjectUrl(d.localPreviewUrl);
                return {
                  ...d,
                  status: "ready",
                  path: res.path,
                  mimeType: res.mimeType ?? compressedMime,
                  width,
                  height,
                  size: res.bytes,
                  localPreviewUrl: undefined,
                };
              }),
            );
          } else {
            const res = await task.uploadResources.uploadAttachment(task.file, {
              kind: "file",
              filename: task.file.name,
            });
            if (
              !activeRef.current ||
              sessionGenRef.current !== task.gen ||
              deletedIdsRef.current.has(task.id)
            ) {
              void task.uploadRpc?.call("attachments.delete", { path: res.path }).catch(() => {});
              return;
            }
            if (task.uploadRpc) draftRpcMapRef.current.set(task.id, task.uploadRpc);
            updateDrafts((prev) =>
              prev.map((d) =>
                d.id === task.id
                  ? {
                      ...d,
                      status: "ready",
                      path: res.path,
                      mimeType: res.mimeType,
                      name: res.name ?? d.name,
                      size: res.bytes,
                    }
                  : d,
              ),
            );
          }
        } catch (err) {
          if (
            !activeRef.current ||
            sessionGenRef.current !== task.gen ||
            deletedIdsRef.current.has(task.id)
          ) {
            return;
          }
          updateDrafts((prev) => {
            const target = prev.find((d) => d.id === task.id);
            revokeObjectUrl(target?.localPreviewUrl);
            return prev.filter((d) => d.id !== task.id);
          });
          draftRpcMapRef.current.delete(task.id);
          const msg = err instanceof Error ? err.message : String(err);
          if (task.kind === "image") {
            toast.error(tRef.current("chat.imageAttachFailed", { message: msg }));
          } else {
            toast.error(
              tRef.current("chat.fileAttachFailed", { name: task.file.name, message: msg }),
            );
          }
        } finally {
          activeUploadsRef.current -= 1;
          pumpUploadQueue();
        }
      })();
    }
  }

  const enqueueFiles = (incoming: readonly File[]) => {
    if (incoming.length === 0 || !resources) return;
    const available = MAX_ATTACHMENTS_PER_MESSAGE - draftsRef.current.length;
    if (available <= 0) {
      toast.error(t("chat.attachmentLimitReached", { max: MAX_ATTACHMENTS_PER_MESSAGE }));
      return;
    }
    let filesToAdd = incoming;
    if (incoming.length > available) {
      toast.error(t("chat.attachmentLimitReached", { max: MAX_ATTACHMENTS_PER_MESSAGE }));
      filesToAdd = incoming.slice(0, available);
    }

    const gen = sessionGenRef.current;
    const newDrafts: DraftAttachment[] = [];
    const newTasks: QueuedUploadTask[] = [];

    for (const file of filesToAdd) {
      const displayName = file.name || "file";
      if (file.size <= 0) {
        toast.error(t("chat.emptyFileNotAllowed", { name: displayName }));
        continue;
      }
      const isImage = isCompressibleImageFile(file);
      if (!isImage && file.size > maxFileBytes) {
        toast.error(
          t("chat.fileTooLarge", {
            name: displayName,
            limit: formatAttachmentBytes(maxFileBytes),
          }),
        );
        continue;
      }

      const id = createDraftId();
      let localPreviewUrl: string | undefined;
      if (isImage && typeof URL.createObjectURL === "function") {
        try {
          localPreviewUrl = URL.createObjectURL(file);
        } catch {
          localPreviewUrl = undefined;
        }
      }
      newDrafts.push({
        id,
        kind: isImage ? "image" : "file",
        name: displayName,
        size: file.size,
        status: isImage ? "compressing" : "uploading",
        ...(localPreviewUrl ? { localPreviewUrl } : {}),
      });
      newTasks.push({
        id,
        file,
        kind: isImage ? "image" : "file",
        gen,
        uploadRpc: rpc,
        uploadResources: resources,
      });
    }

    if (newDrafts.length === 0) return;
    updateDrafts((prev) => [...prev, ...newDrafts]);
    uploadQueueRef.current.push(...newTasks);
    pumpUploadQueue();
  };

  const removeDraft = (id: string) => {
    deletedIdsRef.current.add(id);
    uploadQueueRef.current = uploadQueueRef.current.filter((task) => task.id !== id);
    const target = draftsRef.current.find((d) => d.id === id);
    revokeObjectUrl(target?.localPreviewUrl);
    updateDrafts((prev) => prev.filter((d) => d.id !== id));
    const boundRpc = draftRpcMapRef.current.get(id) ?? rpc;
    draftRpcMapRef.current.delete(id);
    if (target?.path && boundRpc) {
      void boundRpc.call("attachments.delete", { path: target.path }).catch(() => {});
    }
  };

  const commitSent = () => {
    sessionGenRef.current += 1;
    uploadQueueRef.current = [];
    for (const item of draftsRef.current) {
      revokeObjectUrl(item.localPreviewUrl);
    }
    draftsRef.current = [];
    draftRpcMapRef.current.clear();
    deletedIdsRef.current.clear();
    setDrafts([]);
  };

  const hasBusyAttachment = drafts.some((d) => d.status !== "ready");
  const readyAttachments: SendableAttachment[] = [];
  for (const d of drafts) {
    if (d.status !== "ready" || !d.path || !d.mimeType) continue;
    if (d.kind === "image") {
      readyAttachments.push({
        type: "image",
        path: d.path,
        mimeType: d.mimeType,
        ...(d.width !== undefined ? { width: d.width } : {}),
        ...(d.height !== undefined ? { height: d.height } : {}),
      });
    } else {
      readyAttachments.push({
        type: "file",
        path: d.path,
        mimeType: d.mimeType,
        name: d.name,
        ...(d.size !== undefined ? { size: d.size } : {}),
      });
    }
  }

  return {
    drafts,
    hasBusyAttachment,
    readyAttachments,
    enqueueFiles,
    removeDraft,
    commitSent,
  };
}

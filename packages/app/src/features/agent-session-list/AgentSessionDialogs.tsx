import { Suspense, useEffect, useRef } from "react";
import { useI18n } from "@spherse/i18n/react";
import { useFeature } from "../../lib/use-feature";
import { lazyWithRetry } from "../../lib/lazy-with-retry";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import type { AgentSummary, SessionInfo } from "../../lib/types";

const AgentDialog = lazyWithRetry(() =>
  import("../agent-dialog").then((m) => ({ default: m.AgentDialog })),
);
const TriggerDialog = lazyWithRetry(() =>
  import("../agent-trigger").then((m) => ({ default: m.TriggerDialog })),
);
const McpDialog = lazyWithRetry(() =>
  import("../agent-mcp").then((m) => ({ default: m.McpDialog })),
);
const MemoryDialog = lazyWithRetry(() =>
  import("../agent-memory").then((m) => ({ default: m.MemoryDialog })),
);
const SessionStatusDialog = lazyWithRetry(() =>
  import("./SessionStatusDialog").then((m) => ({ default: m.SessionStatusDialog })),
);

export type DialogState =
  | { kind: "none" }
  | { kind: "create-agent" }
  | { kind: "edit-agent"; id: string }
  | { kind: "delete-agent"; agent: AgentSummary }
  | { kind: "delete-session"; session: SessionInfo }
  | { kind: "trigger"; agent: AgentSummary }
  | { kind: "mcp"; agent: AgentSummary }
  | { kind: "memory"; agent: AgentSummary }
  | { kind: "session-status"; session: SessionInfo };

interface AgentSessionDialogsProps {
  dialog: DialogState;
  projectId: string;
  onClose: () => void;
  onCreateAgent: (slug: string, content: string, themeContent: string) => Promise<void>;
  onEditAgent: (slug: string, content: string, themeContent: string) => Promise<void>;
  onDeleteAgent: (agent: AgentSummary) => Promise<void>;
  onDeleteSession: (session: SessionInfo) => Promise<void>;
}

export function AgentSessionDialogs({
  dialog,
  projectId,
  onClose,
  onCreateAgent,
  onEditAgent,
  onDeleteAgent,
  onDeleteSession,
}: AgentSessionDialogsProps) {
  const { t } = useI18n();
  const triggerEnabled = useFeature("agent-trigger");
  const mcpEnabled = useFeature("agent-mcp");
  const memoryEnabled = useFeature("agent-memory");
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (
      (dialog.kind === "trigger" && !triggerEnabled) ||
      (dialog.kind === "mcp" && !mcpEnabled) ||
      (dialog.kind === "memory" && !memoryEnabled)
    ) {
      onCloseRef.current();
    }
  }, [dialog.kind, triggerEnabled, mcpEnabled, memoryEnabled]);

  return (
    <>
      {dialog.kind === "create-agent" && (
        <Suspense fallback={null}>
          <AgentDialog mode="create" onSubmit={onCreateAgent} onCancel={onClose} />
        </Suspense>
      )}
      {dialog.kind === "edit-agent" && (
        <Suspense fallback={null}>
          <AgentDialog mode="edit" agentId={dialog.id} onSubmit={onEditAgent} onCancel={onClose} />
        </Suspense>
      )}
      <AlertDialog
        open={dialog.kind === "delete-agent"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("file-tree.confirmDeleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("agent-session-list.confirmDeleteAgent", {
                name: dialog.kind === "delete-agent" ? dialog.agent.name : "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => {
              if (dialog.kind === "delete-agent") onDeleteAgent(dialog.agent);
            }}>
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={dialog.kind === "delete-session"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("session.confirmDeleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("session.confirmDeleteDescription", {
                title: dialog.kind === "delete-session" ? dialog.session.title ?? t("session.untitled") : "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => {
              if (dialog.kind === "delete-session") onDeleteSession(dialog.session);
            }}>
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {dialog.kind === "trigger" && triggerEnabled && (
        <Suspense fallback={null}>
          <TriggerDialog
            open={true}
            onOpenChange={(open) => { if (!open) onClose(); }}
            agentId={dialog.agent.id}
            projectId={projectId}
          />
        </Suspense>
      )}
      {dialog.kind === "mcp" && mcpEnabled && (
        <Suspense fallback={null}>
          <McpDialog
            open={true}
            onOpenChange={(open) => { if (!open) onClose(); }}
            agentId={dialog.agent.id}
            projectId={projectId}
          />
        </Suspense>
      )}
      {dialog.kind === "memory" && memoryEnabled && (
        <Suspense fallback={null}>
          <MemoryDialog
            open={true}
            onOpenChange={(open) => { if (!open) onClose(); }}
            agentId={dialog.agent.id}
            projectId={projectId}
          />
        </Suspense>
      )}
      {dialog.kind === "session-status" && (
        <Suspense fallback={null}>
          <SessionStatusDialog
            session={dialog.session}
            open={true}
            onOpenChange={(open) => { if (!open) onClose(); }}
          />
        </Suspense>
      )}
    </>
  );
}

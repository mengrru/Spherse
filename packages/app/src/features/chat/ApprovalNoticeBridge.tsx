import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useMatch, useNavigate } from "react-router";
import { useI18n } from "@spherse/i18n/react";
import { useChatSessionStore } from "./runtime/session-store";
import { assembleGroups } from "./model/message-group";
import { collectPendingControls, type PendingControl } from "./model/group-derivations";
import type { ChatEntry } from "./model/entry";
import type { ChatSessionState } from "./runtime/session-state";
import { getCachedAgents, getCachedSession } from "../../queries/project";
import { useFloatingSessionId } from "../floating-chat/use-floating-session-id";

interface PendingApproval {
  kind: "approval" | "question";
  requestId: string;
  sessionId: string;
  projectId: string;
  toolName: string;
  command?: string;
}

const NO_CONTROLS: PendingControl[] = [];
const pendingControlsCache = new WeakMap<ChatEntry[], PendingControl[]>();

function getSessionPendingControls(entries: ChatEntry[]): PendingControl[] {
  const cached = pendingControlsCache.get(entries);
  if (cached !== undefined) return cached;

  const hasPending = entries.some(
    (entry) => entry.kind === "tool-result" && entry.control?.status === "pending",
  );
  if (!hasPending) {
    pendingControlsCache.set(entries, NO_CONTROLS);
    return NO_CONTROLS;
  }

  const controls = collectPendingControls(assembleGroups(entries));
  pendingControlsCache.set(entries, controls);
  return controls;
}

function collectPendingApprovals(
  sessions: Record<string, ChatSessionState>,
): PendingApproval[] {
  const result: PendingApproval[] = [];
  for (const session of Object.values(sessions)) {
    const controls = getSessionPendingControls(session.entries);
    for (const control of controls) {
      result.push({
        ...control,
        sessionId: session.sessionId,
        projectId: session.projectId,
      });
    }
  }
  return result;
}

export function ApprovalNoticeBridge() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const chatMatch = useMatch("/project/:projectId/chat/:sessionId");
  const projectMatch = useMatch("/project/:projectId/*");
  const activeSessionId = chatMatch?.params.sessionId ?? null;
  const activeProjectId = projectMatch?.params.projectId ?? "";
  const floatingSessionId = useFloatingSessionId(activeProjectId);

  const notifiedRef = useRef<Set<string>>(new Set());
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    const check = () => {
      const pending = collectPendingApprovals(useChatSessionStore.getState().sessions);
      const pendingIds = new Set(pending.map((item) => item.requestId));
      notifiedRef.current = new Set([...notifiedRef.current].filter((id) => pendingIds.has(id)));
      for (const item of pending) {
        if (notifiedRef.current.has(item.requestId)) continue;
        if (item.sessionId === activeSessionId) continue;
        if (
          activeProjectId !== "" &&
          item.projectId === activeProjectId &&
          item.sessionId === floatingSessionId
        ) {
          continue;
        }
        notifiedRef.current.add(item.requestId);
        const session = getCachedSession(item.projectId, item.sessionId);
        const agent = session
          ? getCachedAgents(item.projectId).find((candidate) => candidate.id === session.agentId)
          : undefined;
        const title =
          item.kind === "question"
            ? agent?.name
              ? tRef.current("chat.questionToastMessageWithName", { name: agent.name })
              : tRef.current("chat.questionToastMessage")
            : agent?.name
              ? tRef.current("chat.approvalToastMessageWithName", { name: agent.name })
              : tRef.current("chat.approvalToastMessage");
        toast.success(title, {
          action: {
            label: tRef.current("chat.approvalToastAction"),
            onClick: () => navigate(`/project/${item.projectId}/chat/${item.sessionId}`),
          },
        });
      }
    };
    check();
    const unsubscribe = useChatSessionStore.subscribe(check);
    return unsubscribe;
  }, [navigate, activeSessionId, activeProjectId, floatingSessionId]);

  return null;
}

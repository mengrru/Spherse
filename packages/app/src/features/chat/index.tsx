import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentSummary } from "../../lib/types";
import { useNavigate } from "react-router";
import { useHostBridge } from "../../context/host-bridge-context";
import { useProjectCtx } from "../../context/project-context";
import { useConnection, useProjectRpc, useResourceClient } from "../../lib/use-connection";
import { useFeature } from "../../lib/use-feature";
import { useViewport } from "../../hooks/use-viewport";
import { useProjectAgentProfile } from "../../queries/project";
import { useFloatingContentBrowserStore } from "../floating-content-browser/store";
import { useDispatchAction } from "../../ui-sdk";
import { toast } from "sonner";
import { useI18n } from "@spherse/i18n/react";
import { Composer } from "./Composer";
import { Header } from "./Header";
import { MessageList } from "./MessageList";
import { ConnectionBanner } from "./ConnectionBanner";
import { QuickLinkPanel, resolveQuickLinkAction } from "./QuickLinkPanel";
import { ChatAgentProvider } from "./chat-agent-context";
import { useAgentTheme } from "./hooks/useAgentTheme";
import { useChatScroll } from "./hooks/useChatScroll";
import { useChatSession } from "./hooks/useChatSession";
import { useLocateMessage } from "./hooks/useLocateMessage";

export interface ChatProps {
  sessionId: string;
  agent: AgentSummary;
  onNavigateToPath?: (path: string) => void;
  initialMessage?: string;
  onClose?: () => void;
  hideHeader?: boolean;
  locateSeq?: number | null;
  onLocated?: () => void;
}

const NOOP = () => {};

export function Chat({ sessionId, agent, onNavigateToPath, initialMessage, onClose, hideHeader, locateSeq = null, onLocated }: ChatProps) {
  const bridge = useHostBridge();
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const resources = useResourceClient(projectId);
  const { baseUrl, accessToken } = useConnection();
  const { t } = useI18n();
  const navigate = useNavigate();
  const viewport = useViewport();
  const isNarrow = viewport === "narrow";
  const floatingContentEnabled = useFeature("floating-content-browser");
  const floatingChatEnabled = useFeature("floating-chat");
  const dispatchAction = useDispatchAction();
  const openFloat = useFloatingContentBrowserStore((s) => s.openFloat);
  const profileQuery = useProjectAgentProfile(projectId, rpc, agent.id, !hideHeader);
  const quickLinks = useMemo(() => profileQuery.data?.quickLinks ?? [], [profileQuery.data?.quickLinks]);
  const [activeQuickLink, setActiveQuickLink] = useState<string | null>(null);
  const {
    entries,
    groups,
    supersededToolCallIds,
    thinking,
    runningGroupId,
    withdrawableUserId,
    streaming,
    loading,
    connection,
    historyError,
    hasMore,
    loadingMore,
    sendMessage,
    retry,
    withdrawLastTurn,
    abort,
    reconnect,
    retryHistory,
    respondApproval,
    respondQuestion,
    loadMore,
  } = useChatSession({
    rpc,
    sessionId,
    baseUrl,
    projectId,
    agentId: agent.id,
    initialMessage,
    accessToken,
  });
  const { containerRef, isAtBottom, scrollToBottom } = useChatScroll(entries, sessionId, loadingMore, thinking);
  useLocateMessage({
    containerRef,
    rpc,
    sessionId,
    agentId: agent.id,
    locateSeq,
    onLocated: onLocated ?? NOOP,
  });
  const themeHref = useAgentTheme(resources, agent.id, agent.slug, projectId);
  const wasStreamingRef = useRef(false);
  const lastCreditsRefreshRef = useRef(0);

  useEffect(() => {
    wasStreamingRef.current = false;
  }, [sessionId]);

  useEffect(() => {
    const wasStreaming = wasStreamingRef.current;
    wasStreamingRef.current = streaming;
    if (!wasStreaming || streaming) return;
    const auth = bridge.auth;
    if (!auth?.refreshCredits) return;
    const creditsState = auth.getCreditsState?.();
    if (creditsState && creditsState.status === "idle") return;
    const now = Date.now();
    if (now - lastCreditsRefreshRef.current < 2000) return;
    lastCreditsRefreshRef.current = now;
    void auth.refreshCredits();
  }, [streaming, bridge.auth]);

  const handleClose = useCallback(() => {
    onClose?.();
  }, [onClose]);

  const handleFloat = useCallback(() => {
    void dispatchAction("floatSession", { sessionId });
  }, [dispatchAction, sessionId]);

  const handleRespondApproval = useCallback(
    (requestId: string, approved: boolean) => {
      const delivered = respondApproval(requestId, approved);
      if (!delivered) toast.error(t("chat.approvalNotDelivered"));
    },
    [respondApproval, t],
  );

  const handleRespondQuestion = useCallback(
    (requestId: string, answer: string): boolean => {
      const delivered = respondQuestion(requestId, answer);
      if (!delivered) toast.error(t("chat.questionNotDelivered"));
      return delivered;
    },
    [respondQuestion, t],
  );

  const handleScrollToBottom = useCallback(() => {
    scrollToBottom("smooth");
  }, [scrollToBottom]);

  const agentScope = useMemo(() => ({ sessionId, agentId: agent.id }), [sessionId, agent.id]);

  useEffect(() => {
    if (activeQuickLink !== null && !quickLinks.includes(activeQuickLink)) {
      setActiveQuickLink(null);
    }
  }, [quickLinks, activeQuickLink]);

  const handleQuickLink = useCallback(
    (path: string) => {
      const action = resolveQuickLinkAction(viewport, floatingContentEnabled);
      if (action === "panel") {
        setActiveQuickLink((current) => (current === path ? null : path));
        return;
      }
      if (action === "float") {
        openFloat(projectId, path);
        return;
      }
      navigate(`/project/${projectId}/content?path=${encodeURIComponent(path)}`);
    },
    [viewport, floatingContentEnabled, openFloat, projectId, navigate],
  );

  return (
    <ChatAgentProvider agent={agentScope}>
      <div className="relative overflow-hidden @container/chat flex flex-col h-full" data-chat-root>
        {themeHref && <link rel="stylesheet" href={themeHref} />}
        {!hideHeader && (
          <div className="relative shrink-0">
            <Header
              agent={agent}
              quickLinks={quickLinks.length > 0 ? quickLinks : undefined}
              activeQuickLink={isNarrow ? activeQuickLink : null}
              onQuickLink={handleQuickLink}
              onFloat={floatingChatEnabled ? handleFloat : undefined}
              onClose={onClose ? handleClose : undefined}
            />
            {isNarrow && activeQuickLink !== null && (
              <QuickLinkPanel projectId={projectId} path={activeQuickLink} />
            )}
          </div>
        )}
        <ConnectionBanner
          state={connection.state}
          historyError={historyError}
          onReconnect={reconnect}
          onRetryHistory={retryHistory}
        />
        <MessageList
          groups={groups}
          agent={agent}
          thinking={thinking}
          streaming={streaming}
          runningGroupId={runningGroupId}
          withdrawableUserId={withdrawableUserId}
          supersededToolCallIds={supersededToolCallIds}
          loading={loading}
          containerRef={containerRef}
          isAtBottom={isAtBottom}
          onScrollToBottom={handleScrollToBottom}
          onNavigateToPath={onNavigateToPath}
          onRespondApproval={handleRespondApproval}
          onRespondQuestion={handleRespondQuestion}
          onRetry={retry}
          onWithdraw={withdrawLastTurn}
          hasMore={hasMore}
          loadingMore={loadingMore}
          onLoadMore={loadMore}
          locateSeq={locateSeq}
        />
        <Composer
          streaming={streaming}
          loading={loading}
          sessionId={sessionId}
          onSend={sendMessage}
          onAbort={abort}
        />
      </div>
    </ChatAgentProvider>
  );
}

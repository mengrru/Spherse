import { Fragment, useCallback, type RefObject } from "react";
import { useI18n } from "@spherse/i18n/react";
import type { AgentSummary } from "../../lib/types";
import { Button } from "../../components/ui/button";
import { ChevronDownIcon } from "lucide-react";
import type { Bubble, MessageGroup } from "./model/message-group";
import type { ToolItem } from "./model/tool-item";
import { seqFromPersistedEntryId, type UserEntry } from "./model/entry";
import { AssistantBubble } from "./AssistantBubble";
import { UserBubble } from "./UserBubble";
import { TriggerTurnGroup } from "./TriggerTurnGroup";
import { ThoughtBlock } from "./ThoughtBlock";
import { ToolCards } from "./ToolCards";
import { ThinkingIndicator } from "./ThinkingIndicator";
import { useDelayedLoading } from "../../hooks/use-delayed-loading";

interface MessageListProps {
  groups: MessageGroup[];
  agent: AgentSummary;
  thinking: boolean;
  streaming?: boolean;
  runningGroupId?: string | null;
  withdrawableUserId: string | null;
  supersededToolCallIds: Set<string>;
  loading?: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  isAtBottom: boolean;
  onScrollToBottom: () => void;
  onNavigateToPath?: (path: string) => void;
  onRespondApproval?: (requestId: string, approved: boolean) => void;
  onRespondQuestion?: (requestId: string, answer: string) => boolean | void;
  onRetry?: () => void;
  onWithdraw?: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  locateSeq?: number | null;
}

const singletonToolCache = new WeakMap<ToolItem, ToolItem[]>();

function asToolList(tool: ToolItem): ToolItem[] {
  let cached = singletonToolCache.get(tool);
  if (!cached) {
    cached = [tool];
    singletonToolCache.set(tool, cached);
  }
  return cached;
}

function groupContainsSeq(group: MessageGroup, seq: number | null): boolean {
  if (seq === null) return false;
  if (group.user?.seq === seq) return true;
  return group.bubbles.some((bubble) => bubble.seq === seq);
}

export function MessageList({
  groups,
  agent,
  thinking,
  streaming = false,
  runningGroupId,
  withdrawableUserId,
  supersededToolCallIds,
  loading = false,
  containerRef,
  isAtBottom,
  onScrollToBottom,
  onNavigateToPath,
  onRespondApproval,
  onRespondQuestion,
  onRetry,
  onWithdraw,
  hasMore,
  loadingMore,
  onLoadMore,
  locateSeq = null,
}: MessageListProps) {
  const { t } = useI18n();
  const showLoading = useDelayedLoading(loading && groups.length === 0);

  const lastGroup = groups[groups.length - 1];
  const lastGroupId = lastGroup?.id;
  const lastBubbleId = lastGroup?.bubbles[lastGroup.bubbles.length - 1]?.id;
  const retryTargetUserId = !lastBubbleId && lastGroup?.user ? lastGroup.user.id : undefined;

  const renderUser = useCallback(
    (_group: MessageGroup, user: UserEntry) => (
      <UserBubble
        key={`u:${user.id}`}
        text={user.text}
        attachments={user.attachments}
        sendFailed={user.sendFailed}
        timestamp={user.time}
        showTime
        entrySeq={user.seq}
        onWithdraw={user.id === withdrawableUserId ? onWithdraw : undefined}
        onRetry={user.id === retryTargetUserId ? onRetry : undefined}
      />
    ),
    [withdrawableUserId, onWithdraw, retryTargetUserId, onRetry],
  );

  const renderBubble = useCallback(
    (group: MessageGroup, bubble: Bubble, index: number) => {
      const showTime = index === group.bubbles.length - 1;
      const isRetryTarget = bubble.id === lastBubbleId;
      const entrySeq = bubble.seq ?? seqFromPersistedEntryId(bubble.entryId);
      const isActiveGroup = streaming && group.id === lastGroupId;
      if (bubble.kind === "thought") {
        return (
          <ThoughtBlock
            key={bubble.id}
            tools={bubble.tools}
            awaiting={bubble.awaiting}
            active={isActiveGroup}
            timestamp={bubble.timestamp}
            showTime={showTime}
            runChanges={bubble.runChanges}
            onNavigateToPath={onNavigateToPath}
          />
        );
      }
      if (bubble.kind === "cards") {
        return (
          <ToolCards
            key={bubble.id}
            tools={bubble.tools}
            timestamp={bubble.timestamp}
            showTime={showTime}
            supersededToolCallIds={supersededToolCallIds}
            onRespondApproval={onRespondApproval}
            onRespondQuestion={onRespondQuestion}
          />
        );
      }
      if (bubble.kind === "tool-result") {
        if (bubble.tool.card) {
          return (
            <ToolCards
              key={bubble.id}
              tools={asToolList(bubble.tool)}
              supersededToolCallIds={supersededToolCallIds}
              onRespondApproval={onRespondApproval}
              onRespondQuestion={onRespondQuestion}
            />
          );
        }
        return (
          <ThoughtBlock
            key={bubble.id}
            tools={asToolList(bubble.tool)}
            showTime={showTime}
            onNavigateToPath={onNavigateToPath}
          />
        );
      }
      if (bubble.kind === "error") {
        return (
          <AssistantBubble
            key={bubble.id}
            agent={agent}
            text=""
            error={bubble.error}
            timestamp={bubble.timestamp}
            showTime={showTime}
            entrySeq={entrySeq}
            onRetry={isRetryTarget ? onRetry : undefined}
          />
        );
      }
      return (
        <AssistantBubble
          key={bubble.id}
          agent={agent}
          text={bubble.text}
          streaming={bubble.streaming}
          error={bubble.error}
          timestamp={bubble.timestamp}
          runChanges={bubble.runChanges}
          showTime={showTime}
          entrySeq={entrySeq}
          onNavigateToPath={onNavigateToPath}
          onRetry={isRetryTarget ? onRetry : undefined}
        />
      );
    },
    [
      lastBubbleId,
      streaming,
      lastGroupId,
      onNavigateToPath,
      supersededToolCallIds,
      onRespondApproval,
      onRespondQuestion,
      agent,
      onRetry,
    ],
  );

  if (loading && groups.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-4">
        {showLoading && (
          <div className="text-sm text-muted-foreground animate-[sp-fade-in_130ms_ease-out_both] motion-reduce:animate-none">
            {t("common.loading")}
          </div>
        )}
      </div>
    );
  }
  if (groups.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 p-4">
        <div className="text-muted-foreground text-sm font-medium">{agent.name}</div>
        <div className="text-muted-foreground text-sm">{t("chat.startConversation")}</div>
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-0">
      <div ref={containerRef} className="h-full overflow-y-auto flex flex-col-reverse [overflow-anchor:none]" data-chat-messages>
        <div className="mx-auto flex w-full max-w-4xl shrink-0 flex-col-reverse gap-3 px-3 py-3 @[560px]/chat:px-4 @[560px]/chat:py-4">
          {thinking && (
            <div className="self-start">
              <ThinkingIndicator />
            </div>
          )}
          {[...groups].reverse().map((group) =>
            group.kind === "trigger-turn" ? (
              <TriggerTurnGroup
                key={group.id}
                group={group}
                running={group.id === runningGroupId}
                forceOpen={groupContainsSeq(group, locateSeq)}
                renderUser={renderUser}
                renderBubble={renderBubble}
              />
            ) : (
              <Fragment key={group.id}>
                {[...group.bubbles].reverse().map((bubble, reversedIndex) =>
                  renderBubble(group, bubble, group.bubbles.length - 1 - reversedIndex),
                )}
                {group.user && renderUser(group, group.user)}
              </Fragment>
            ),
          )}
          {hasMore && (
            <div className="flex justify-center py-2">
              <Button
                variant="outline"
                size="sm"
                disabled={loadingMore}
                onClick={onLoadMore}
              >
                {loadingMore ? t("common.loading") : t("chat.loadMore")}
              </Button>
            </div>
          )}
        </div>
      </div>
      {!isAtBottom && (
        <div className="absolute bottom-4 end-4">
          <Button
            variant="outline"
            size="icon-lg"
            className="rounded-full bg-background shadow-md"
            onClick={onScrollToBottom}
            title={t("chat.scrollToBottom")}
            aria-label={t("chat.scrollToBottom")}
          >
            <ChevronDownIcon />
          </Button>
        </div>
      )}
    </div>
  );
}

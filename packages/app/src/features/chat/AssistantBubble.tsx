import { memo, useCallback, useEffect, useState } from "react";
import type { AgentSummary } from "../../lib/types";
import type { FileChangeCard } from "./types";
import type { EntryError } from "./model/entry";
import { MarkdownContent } from "../../components/markdown-content/MarkdownContent";
import { StreamingMarkdown } from "../../components/markdown-content/StreamingMarkdown";
import { CopyButton } from "./CopyButton";
import { ErrorMessageSection } from "./ErrorMessageSection";
import { FileViewerCard } from "./FileViewerCard";
import { formatMessageTime } from "./lib/format-time";
import { useOpenExternalLink } from "../browser/open-external-url";

const FADE_SETTLE_MS = 500;

interface AssistantBubbleProps {
  agent: AgentSummary;
  text: string;
  streaming?: boolean;
  error?: EntryError;
  timestamp?: number;
  runChanges?: FileChangeCard[];
  showTime?: boolean;
  entrySeq?: number;
  onNavigateToPath?: (path: string) => void;
  onRetry?: () => void;
}

export const AssistantBubble = memo(function AssistantBubble({
  agent,
  text,
  streaming,
  error,
  timestamp,
  runChanges,
  showTime,
  entrySeq,
  onNavigateToPath,
  onRetry,
}: AssistantBubbleProps) {
  const openLink = useOpenExternalLink();
  const isStreaming = Boolean(streaming);
  const [prevStreaming, setPrevStreaming] = useState(isStreaming);
  const [settling, setSettling] = useState(false);

  if (isStreaming !== prevStreaming) {
    setPrevStreaming(isStreaming);
    if (prevStreaming && !isStreaming) {
      setSettling(true);
    } else if (isStreaming) {
      setSettling(false);
    }
  }

  useEffect(() => {
    if (!settling) return;
    const timer = setTimeout(() => setSettling(false), FADE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [settling]);

  const handleLinkClick = useCallback(
    async (href: string, event: React.MouseEvent<HTMLAnchorElement>) => {
      if (!href) return;
      event.preventDefault();
      if (href.startsWith("#")) {
        if (href.length > 1) {
          document.getElementById(href.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        return;
      }
      openLink(href);
    },
    [openLink],
  );

  const useStreamingRenderer = isStreaming || settling;

  return (
    <div
      className="group max-w-[95%] @[560px]/chat:max-w-[85%] min-w-0 flex items-start gap-1.5 self-start flex-row"
      data-chat-message
      data-role="assistant"
      data-entry-seq={entrySeq}
    >
      <div className="flex min-w-0 flex-col gap-1 items-start @[560px]/chat:flex-row @[560px]/chat:items-end @[560px]/chat:gap-1.5">
        <div
          data-chat-bubble
          className="max-w-full min-w-0 overflow-hidden rounded-lg px-3.5 py-2.5 leading-7 break-words border border-border bg-card text-card-foreground"
        >
          <div className="text-[11px] font-semibold mb-1 opacity-70">
            {agent.alias || agent.name}
          </div>
          <div className="text-sm">
            {useStreamingRenderer ? (
              <StreamingMarkdown linkClassName="text-inherit" onLinkClick={handleLinkClick}>
                {text}
              </StreamingMarkdown>
            ) : (
              <MarkdownContent variant="chat" linkClassName="text-inherit" onLinkClick={handleLinkClick}>
                {text}
              </MarkdownContent>
            )}
          </div>
          {error && (
            <ErrorMessageSection
              error={error.message}
              errorCode={error.code}
              onRetry={error.retrySuppressed ? undefined : onRetry}
            />
          )}
          {runChanges && runChanges.length > 0 && (
            <div className="mt-5">
              {runChanges.map((change) => (
                <FileViewerCard key={change.path} change={change} onNavigateToPath={onNavigateToPath} />
              ))}
            </div>
          )}
        </div>
        {!isStreaming && (
          <div className="flex items-center gap-1 pb-1 opacity-100 [@media(hover:hover)]:@[560px]/chat:opacity-0 [@media(hover:hover)]:@[560px]/chat:transition-opacity [@media(hover:hover)]:@[560px]/chat:group-hover:opacity-100 [@media(hover:hover)]:@[560px]/chat:group-focus-within:opacity-100">
            <CopyButton text={text} />
            {showTime && timestamp && (
              <time className="text-[11px] text-muted-foreground whitespace-nowrap">
                {formatMessageTime(timestamp)}
              </time>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

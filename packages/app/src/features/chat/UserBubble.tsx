import { memo, useCallback } from "react";
import type { ChatAttachment } from "./types";
import { MarkdownContent } from "../../components/markdown-content/MarkdownContent";
import { CopyButton } from "./CopyButton";
import { MessageAttachments } from "./MessageAttachments";
import { SendFailedBar } from "./SendFailedBar";
import { WithdrawButton } from "./WithdrawButton";
import { formatMessageTime } from "./lib/format-time";
import { useOpenExternalLink } from "../browser/open-external-url";

interface UserBubbleProps {
  text: string;
  attachments?: ChatAttachment[];
  sendFailed?: boolean;
  timestamp?: number;
  showTime?: boolean;
  entrySeq?: number;
  onWithdraw?: () => void;
  onRetry?: () => void;
}

export const UserBubble = memo(function UserBubble({
  text,
  attachments,
  sendFailed,
  timestamp,
  showTime,
  entrySeq,
  onWithdraw,
  onRetry,
}: UserBubbleProps) {
  const openLink = useOpenExternalLink();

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

  return (
    <div
      className="group max-w-[95%] @[560px]/chat:max-w-[85%] min-w-0 flex items-start gap-1.5 self-end flex-row-reverse"
      data-chat-message
      data-role="user"
      data-entry-seq={entrySeq}
    >
      <div className="flex max-w-full min-w-0 flex-col items-end gap-1">
        <div
          data-chat-bubble
          className="max-w-full min-w-0 overflow-hidden rounded-lg px-3.5 py-2.5 leading-7 break-words bg-primary text-primary-foreground"
        >
          {text.trim().length > 0 ? (
            <div className="text-sm">
              <MarkdownContent variant="chat" plain linkClassName="text-inherit" onLinkClick={handleLinkClick}>{text}</MarkdownContent>
            </div>
          ) : null}
          {attachments && attachments.length > 0 && (
            <MessageAttachments attachments={attachments} hasText={text.trim().length > 0} />
          )}
        </div>
        {sendFailed && <SendFailedBar onRetry={onRetry} />}
        <div className="flex h-6 items-center gap-1">
          {onWithdraw && <WithdrawButton onWithdraw={onWithdraw} />}
          {text.trim().length > 0 ? <CopyButton text={text} /> : null}
          {showTime && timestamp && (
            <time className="text-2xs text-muted-foreground whitespace-nowrap">
              {formatMessageTime(timestamp)}
            </time>
          )}
        </div>
      </div>
    </div>
  );
});

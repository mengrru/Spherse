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
      <div className="flex min-w-0 flex-col gap-1 items-end @[560px]/chat:flex-row-reverse @[560px]/chat:items-end @[560px]/chat:gap-1.5">
        <div className="flex max-w-full min-w-0 flex-col items-end">
          <div
            data-chat-bubble
            className="max-w-full min-w-0 overflow-hidden rounded-lg px-3.5 py-2.5 leading-7 break-words bg-primary text-primary-foreground"
          >
            <div className="text-sm">
              <MarkdownContent variant="chat" plain linkClassName="text-inherit" onLinkClick={handleLinkClick}>{text}</MarkdownContent>
            </div>
            {attachments && attachments.length > 0 && (
              <MessageAttachments attachments={attachments} />
            )}
          </div>
          {sendFailed && <SendFailedBar onRetry={onRetry} />}
        </div>
        <div className="flex items-center gap-1 pb-1 opacity-100 [@media(hover:hover)]:@[560px]/chat:opacity-0 [@media(hover:hover)]:@[560px]/chat:transition-opacity [@media(hover:hover)]:@[560px]/chat:group-hover:opacity-100 [@media(hover:hover)]:@[560px]/chat:group-focus-within:opacity-100 @[560px]/chat:flex-row-reverse">
          {onWithdraw && <WithdrawButton onWithdraw={onWithdraw} />}
          <CopyButton text={text} />
          {showTime && timestamp && (
            <time className="text-[11px] text-muted-foreground whitespace-nowrap">
              {formatMessageTime(timestamp)}
            </time>
          )}
        </div>
      </div>
    </div>
  );
});

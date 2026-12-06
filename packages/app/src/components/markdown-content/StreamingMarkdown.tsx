import { memo, useMemo, useState } from "react";
import Markdown, { type Components, type Options } from "react-markdown";
import rehypeSlug from "rehype-slug";
import { CHAT_REMARK_PLUGINS, useMarkdownComponents } from "./markdown-components";
import { rehypeStreamFade } from "./rehype-stream-fade";
import { splitMarkdownBlocks } from "./split-markdown-blocks";

const MID_STREAM_SKIP_THRESHOLD = 200;

interface StreamingMarkdownProps {
  children: string;
  linkClassName?: string;
  onLinkClick?: (href: string, event: React.MouseEvent<HTMLAnchorElement>) => void;
}

interface BlockFadeHistory {
  lastText: string;
  skipBeforeOffset: number;
  cutOffsets: number[];
}

function commonPrefixLength(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  let i = 0;
  while (i < len && a.charCodeAt(i) === b.charCodeAt(i)) {
    i++;
  }
  return i;
}

interface StreamingMarkdownBlockProps {
  block: string;
  skipInitialFade: boolean;
  components: Components;
}

const StreamingMarkdownBlock = memo(function StreamingMarkdownBlock({
  block,
  skipInitialFade,
  components,
}: StreamingMarkdownBlockProps) {
  const [history, setHistory] = useState<BlockFadeHistory>(() => {
    const skip = skipInitialFade ? block.length : 0;
    return {
      lastText: block,
      skipBeforeOffset: skip,
      cutOffsets: [skip],
    };
  });

  let current = history;
  if (block !== history.lastText) {
    const prefix = commonPrefixLength(history.lastText, block);
    const trimmedCuts = history.cutOffsets.filter((cut) => cut <= prefix);
    if (trimmedCuts.length === 0 || trimmedCuts[trimmedCuts.length - 1] < prefix) {
      trimmedCuts.push(prefix);
    }
    current = {
      lastText: block,
      skipBeforeOffset: Math.min(history.skipBeforeOffset, prefix),
      cutOffsets: trimmedCuts,
    };
    setHistory(current);
  }

  const rehypePlugins = useMemo<Options["rehypePlugins"]>(
    () => [
      rehypeSlug,
      [
        rehypeStreamFade,
        {
          skipBeforeOffset: current.skipBeforeOffset,
          cutOffsets: current.cutOffsets,
          sourceText: block,
        },
      ],
    ],
    [current.skipBeforeOffset, current.cutOffsets, block],
  );

  return (
    <Markdown
      remarkPlugins={CHAT_REMARK_PLUGINS}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {block}
    </Markdown>
  );
});

export const StreamingMarkdown = memo(function StreamingMarkdown({
  children,
  linkClassName,
  onLinkClick,
}: StreamingMarkdownProps) {
  const [initialBlockCount] = useState(() =>
    children.length > MID_STREAM_SKIP_THRESHOLD ? splitMarkdownBlocks(children).length : 0,
  );
  const blocks = useMemo(() => splitMarkdownBlocks(children), [children]);
  const components = useMarkdownComponents("chat", undefined, linkClassName, onLinkClick);

  return (
    <div className="break-words text-sm leading-6">
      {blocks.map((block, index) => (
        <StreamingMarkdownBlock
          key={index}
          block={block}
          skipInitialFade={index < initialBlockCount}
          components={components}
        />
      ))}
    </div>
  );
});

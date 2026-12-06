import { memo } from "react";
import Markdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import rehypeSlug from "rehype-slug";
import { CHAT_REMARK_PLUGINS, useMarkdownComponents } from "./markdown-components";
import { remarkPlainStructure } from "./remark-plain-structure";

export interface MarkdownContentProps {
  children: string;
  variant?: "chat" | "document";
  plain?: boolean;
  resolveImageSrc?: (src: string) => string;
  linkClassName?: string;
  onLinkClick?: (href: string, event: React.MouseEvent<HTMLAnchorElement>) => void;
}

const PLAIN_ALLOWED_ELEMENTS = ["p", "br", "blockquote", "pre", "code", "a"];

const PLAIN_REMARK_PLUGINS: Options["remarkPlugins"] = [remarkGfm, remarkPlainStructure, remarkBreaks];
const DOCUMENT_REMARK_PLUGINS: Options["remarkPlugins"] = [remarkGfm];
const DEFAULT_REHYPE_PLUGINS: Options["rehypePlugins"] = [rehypeSlug];

export const MarkdownContent = memo(function MarkdownContent({
  children,
  variant = "document",
  plain,
  resolveImageSrc,
  linkClassName,
  onLinkClick,
}: MarkdownContentProps) {
  const components = useMarkdownComponents(variant, resolveImageSrc, linkClassName, onLinkClick);

  return (
    <div className={variant === "chat" ? "break-words text-sm leading-6" : "break-words text-sm leading-7"}>
      <Markdown
        remarkPlugins={plain ? PLAIN_REMARK_PLUGINS : variant === "chat" ? CHAT_REMARK_PLUGINS : DOCUMENT_REMARK_PLUGINS}
        rehypePlugins={DEFAULT_REHYPE_PLUGINS}
        allowedElements={plain ? PLAIN_ALLOWED_ELEMENTS : undefined}
        unwrapDisallowed={plain}
        components={components}
      >
        {children}
      </Markdown>
    </div>
  );
});

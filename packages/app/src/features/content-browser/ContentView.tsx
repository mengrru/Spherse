import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useI18n } from "@spherse/i18n/react";
import { toast } from "sonner";
import { MarkdownContent } from "../../components/markdown-content/MarkdownContent";
import { SandboxedHtmlFrame } from "../../components/SandboxedHtmlFrame";
import type { SdkContainer } from "../../ui-sdk/iframe-registry";
import { Textarea } from "../../components/ui/textarea";
import { RpcErrorCode } from "@spherse/contracts";
import { useProjectCtx } from "../../context/project-context";
import { isRpcError } from "../../lib/rpc/errors";
import { useProjectRpc, useResourceClient } from "../../lib/use-connection";
import { cn, mergeRefs } from "../../lib/utils";
import { useDelayedLoading } from "../../hooks/use-delayed-loading";
import { useFadeReveal } from "../../hooks/use-fade-reveal";
import { usePreviewTicketStatus } from "../../stores/preview-ticket-store";
import { useOpenExternalLink } from "../browser/open-external-url";
import { FindBar } from "./FindBar";
import { FrontMatterPanel } from "./FrontMatterPanel";
import { UnsupportedFileCard } from "./UnsupportedFileCard";
import { VideoPreview } from "./VideoPreview";
import { resolveMarkdownImagePath } from "./image-path";
import { resolveMarkdownLink } from "./markdown-link";
import { parseFrontmatter } from "./frontmatter";
import { useFindScope } from "./find-scope";

interface ContentViewProps {
  filePath: string;
  content: string | null;
  binary: boolean;
  contentRef?: RefObject<HTMLDivElement | null>;
  loading: boolean;
  error: string | null;
  isMarkdown: boolean;
  isHtml: boolean;
  isImage: boolean;
  isVideo: boolean;
  htmlView: "preview" | "source";
  isEditing: boolean;
  editedContent: string;
  onEditedContentChange: (content: string) => void;
  refreshKey: number;
  findOpen?: boolean;
  onFindOpenChange?: (open: boolean) => void;
  onOpenFile?: (path: string) => void;
  container?: SdkContainer;
}

export function ContentView({
  filePath,
  content,
  binary,
  contentRef,
  loading,
  error,
  isMarkdown,
  isHtml,
  isImage,
  isVideo,
  htmlView,
  isEditing,
  editedContent,
  onEditedContentChange,
  refreshKey,
  findOpen: findOpenProp,
  onFindOpenChange,
  onOpenFile,
  container = "content-preview",
}: ContentViewProps) {
  const { t } = useI18n();
  const { projectId } = useProjectCtx();
  const rpc = useProjectRpc(projectId);
  const resources = useResourceClient(projectId);
  const { readyEpoch } = usePreviewTicketStatus(projectId);
  const openLink = useOpenExternalLink();
  const navigate = useNavigate();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const { isActive: isActiveFindScope, setOwnRoot: setFindScopeRoot } = useFindScope();
  const scrollAreaRef = useMemo(
    () => mergeRefs(contentRef, scrollRef, setFindScopeRoot),
    [contentRef, setFindScopeRoot],
  );
  const { frontmatter, body } = useMemo(
    () => (isMarkdown && content ? parseFrontmatter(content) : { frontmatter: null, body: content ?? "" }),
    [isMarkdown, content],
  );
  const resolveImageSrc = useCallback(
    (src: string) => {
      void readyEpoch;
      const projectPath = resolveMarkdownImagePath(src, filePath);
      return resources.getPreviewUrl(projectPath);
    },
    [filePath, resources, readyEpoch],
  );
  const handleLinkClick = useCallback(
    async (href: string, event: React.MouseEvent<HTMLAnchorElement>) => {
      const resolved = resolveMarkdownLink(href, filePath);
      if (resolved.kind === "external") {
        event.preventDefault();
        openLink(href);
        return;
      }
      if (resolved.kind === "anchor") {
        event.preventDefault();
        if (resolved.anchor) {
          findAnchor(scrollRef.current, resolved.anchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        return;
      }
      event.preventDefault();
      if (!resolved.path) return;
      try {
        const stat = await rpc.call("content.stat", { path: resolved.path });
        if (stat.isDirectory) {
          toast.error(t("content-browser.loadError.failed"));
          return;
        }
      } catch (err) {
        if (isRpcError(err, RpcErrorCode.AppNotFound, RpcErrorCode.AppAccessDenied)) {
          toast.error(t("content-browser.linkNotFound", { path: resolved.path }));
        } else {
          toast.error(t("content-browser.loadError.failed"));
        }
        return;
      }
      if (onOpenFile) onOpenFile(resolved.path);
      else navigate(`/project/${projectId}/content?path=${encodeURIComponent(resolved.path)}`);
    },
    [filePath, rpc, projectId, navigate, t, openLink, onOpenFile],
  );

  const findEnabled =
    !isEditing &&
    !loading &&
    !error &&
    !binary &&
    content !== null &&
    !isImage &&
    !isVideo &&
    !(isHtml && htmlView === "preview");

  const [internalFindOpen, setInternalFindOpen] = useState(false);
  const findOpen = (findOpenProp ?? internalFindOpen) && findEnabled;
  const setFindOpen = onFindOpenChange ?? setInternalFindOpen;
  const showLoading = useDelayedLoading(loading && !isImage && !(isHtml && htmlView === "preview"));
  const imageReveal = useFadeReveal(`${projectId}:${filePath}:${refreshKey}:${readyEpoch}`);

  useEffect(() => {
    if (!findEnabled) setFindOpen(false);
  }, [findEnabled, setFindOpen]);

  useEffect(() => {
    if (!findEnabled) return;
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        if (!isActiveFindScope()) return;
        event.preventDefault();
        setFindOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [findEnabled, setFindOpen, isActiveFindScope]);

  if (isHtml && htmlView === "preview" && !isEditing && !error) {
    return (
      <SandboxedHtmlFrame
        projectId={projectId}
        filePath={filePath}
        container={container}
        reloadKey={refreshKey}
        className="flex-1 w-full border-0"
        title="HTML Preview"
      />
    );
  }

  if (isImage && !error) {
    const imageUrl = resources.getPreviewUrl(filePath, refreshKey > 0 ? refreshKey : undefined);
    return (
      <div className="flex flex-1 items-center justify-center overflow-auto bg-muted p-4">
        {imageUrl ? (
          <img
            key={`${refreshKey}-${readyEpoch}`}
            src={imageUrl}
            alt={filePath}
            className={cn("max-h-full max-w-full rounded-lg object-contain", imageReveal.className)}
            onLoad={imageReveal.onLoad}
            onError={imageReveal.onError}
            onAnimationStart={imageReveal.onAnimationStart}
            onAnimationEnd={imageReveal.onAnimationEnd}
          />
        ) : null}
      </div>
    );
  }

  if (isVideo && !loading && !error) {
    return <VideoPreview filePath={filePath} refreshKey={refreshKey} />;
  }

  if (isEditing) {
    return (
      <Textarea
        className="min-h-0 flex-1 resize-none rounded-none border-none bg-background p-4 font-mono text-base leading-relaxed shadow-none focus-visible:ring-0"
        value={editedContent}
        onChange={(event) => onEditedContentChange(event.target.value)}
        spellCheck={false}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {findOpen && (
        <FindBar
          containerRef={scrollRef}
          contentKey={`${filePath}#${refreshKey}`}
          onClose={() => setFindOpen(false)}
        />
      )}
      <div ref={scrollAreaRef} className="flex-1 overflow-y-auto p-4">
        {showLoading && (
          <p className="p-8 text-center text-muted-foreground animate-[sp-fade-in_130ms_ease-out_both] motion-reduce:animate-none">
            {t("common.loading")}
          </p>
        )}
        {error && <p className="p-8 text-center break-words text-destructive">{error}</p>}
        {!loading && !error && binary && <UnsupportedFileCard filePath={filePath} />}
        {!loading && !error && !binary && content !== null && (
          isMarkdown ? (
            <div data-content-doc className="rounded-lg border border-border bg-card p-6 text-card-foreground">
              {frontmatter && <FrontMatterPanel data={frontmatter} />}
              <MarkdownContent variant="document" resolveImageSrc={resolveImageSrc} onLinkClick={handleLinkClick}>{body}</MarkdownContent>
            </div>
          ) : (
            <pre className="break-words rounded-lg border border-border bg-card p-4 font-mono text-sm leading-relaxed whitespace-pre-wrap">{content}</pre>
          )
        )}
      </div>
    </div>
  );
}

function findAnchor(root: HTMLElement | null, id: string): Element | undefined {
  if (!root) return undefined;
  return Array.from(root.querySelectorAll("[id]")).find((el) => el.id === id);
}

import { useEffect, useMemo, useState } from "react";
import { ChevronDownIcon, ChevronUpIcon, ExternalLinkIcon, ImageOffIcon } from "lucide-react";
import { useI18n } from "@spherse/i18n/react";
import type { ImageSearchCardItem } from "@spherse/core";
import type { ImageSearchCard } from "./types";
import { useHostBridge } from "../../context/host-bridge-context";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";

const INITIAL_VISIBLE_COUNT = 8;

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function dedupeUrls(candidates: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of candidates) {
    if (!url || seen.has(url) || !isSafeHttpUrl(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

function FallbackImage({
  urls,
  alt,
  className,
  placeholderClassName,
}: {
  urls: readonly string[];
  alt: string;
  className: string;
  placeholderClassName: string;
}) {
  const { t } = useI18n();
  const urlsKey = urls.join("\n");
  const [index, setIndex] = useState(0);

  useEffect(() => {
    setIndex(0);
  }, [urlsKey]);

  const currentUrl = urls[index];
  if (!currentUrl) {
    return (
      <div className={placeholderClassName} role="img" aria-label={alt}>
        <ImageOffIcon className="size-5 shrink-0 text-muted-foreground" />
        <span className="text-2xs text-muted-foreground">{t("chat.imageSearchLoadFailed")}</span>
      </div>
    );
  }

  return (
    <img
      src={currentUrl}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      className={className}
      onError={() => setIndex((prev) => prev + 1)}
    />
  );
}

function ImageSearchTile({
  item,
  onSelect,
  onOpenExternal,
}: {
  item: ImageSearchCardItem;
  onSelect: () => void;
  onOpenExternal: (url: string) => void;
}) {
  const { t } = useI18n();
  const thumbUrls = useMemo(
    () => dedupeUrls([item.thumbnailUrl, item.imageUrl, item.originUrl]),
    [item.thumbnailUrl, item.imageUrl, item.originUrl],
  );
  const alt = item.imageAlt || item.title;
  const hasPageUrl = Boolean(item.pageUrl && isSafeHttpUrl(item.pageUrl));

  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-md border border-border bg-background">
      <button
        type="button"
        onClick={onSelect}
        aria-label={t("chat.imageSearchPreview", { title: item.title })}
        className="group/tile relative aspect-[4/3] w-full cursor-pointer overflow-hidden bg-muted p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <FallbackImage
          urls={thumbUrls}
          alt={alt}
          className="size-full object-cover transition-transform duration-150 group-hover/tile:scale-[1.03]"
          placeholderClassName="flex size-full flex-col items-center justify-center gap-1 p-2 text-center"
        />
      </button>
      <div className="flex min-w-0 items-center gap-1 px-2 py-1.5">
        <div className="min-w-0 flex-1 text-start">
          <p className="truncate text-2xs font-medium text-foreground" title={item.title}>
            {item.title}
          </p>
          {item.siteName ? (
            <p className="truncate text-3xs text-muted-foreground" title={item.siteName}>
              {item.siteName}
            </p>
          ) : null}
        </div>
        {hasPageUrl ? (
          <button
            type="button"
            onClick={() => onOpenExternal(item.pageUrl)}
            title={t("chat.imageSearchOpenSource")}
            aria-label={t("chat.imageSearchOpenSource")}
            className="shrink-0 rounded-sm p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ExternalLinkIcon className="size-3" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

interface ImageSearchCardRendererProps {
  card: ImageSearchCard;
}

export function ImageSearchCardRenderer({ card }: ImageSearchCardRendererProps) {
  const { t } = useI18n();
  const bridge = useHostBridge();
  const [expanded, setExpanded] = useState(false);
  const [previewItem, setPreviewItem] = useState<ImageSearchCardItem | null>(null);

  const totalCount = card.items.length;
  if (totalCount === 0) return null;

  const hasOverflow = totalCount > INITIAL_VISIBLE_COUNT;
  const visibleItems = expanded || !hasOverflow ? card.items : card.items.slice(0, INITIAL_VISIBLE_COUNT);
  const headerTitle =
    card.query || (card.mode === "image" ? t("chat.imageSearchByImage") : t("chat.imageSearchTitle"));

  const openExternal = (url: string) => {
    if (!isSafeHttpUrl(url)) return;
    void bridge.openExternal(url).catch(() => {});
  };

  const previewUrls = previewItem
    ? dedupeUrls([previewItem.imageUrl, previewItem.originUrl, previewItem.thumbnailUrl])
    : [];

  return (
    <div className="my-2 w-full min-w-0 overflow-hidden rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs font-medium text-foreground" title={headerTitle}>
          {headerTitle}
        </span>
        <span className="shrink-0 text-2xs text-muted-foreground">
          {t("chat.imageSearchCount", { count: totalCount })}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
        {visibleItems.map((item, idx) => (
          <ImageSearchTile
            key={`${item.pageUrl}-${item.thumbnailUrl ?? item.imageUrl ?? idx}-${idx}`}
            item={item}
            onSelect={() => setPreviewItem(item)}
            onOpenExternal={openExternal}
          />
        ))}
      </div>

      {hasOverflow ? (
        <div className="mt-2 flex justify-center">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setExpanded((prev) => !prev)}
            className="h-7 text-xs text-muted-foreground"
          >
            {expanded ? (
              <>
                <ChevronUpIcon className="size-3.5" />
                {t("chat.imageSearchCollapse")}
              </>
            ) : (
              <>
                <ChevronDownIcon className="size-3.5" />
                {t("chat.imageSearchShowAll", { count: totalCount })}
              </>
            )}
          </Button>
        </div>
      ) : null}

      <Dialog open={previewItem !== null} onOpenChange={(open) => { if (!open) setPreviewItem(null); }}>
        <DialogContent className="sm:max-w-2xl">
          {previewItem ? (
            <>
              <DialogHeader>
                <DialogTitle className="pe-6 text-start">{previewItem.title}</DialogTitle>
                {previewItem.siteName ? (
                  <DialogDescription className="text-start">{previewItem.siteName}</DialogDescription>
                ) : null}
              </DialogHeader>
              <div className="flex max-h-[70vh] min-h-40 items-center justify-center overflow-hidden rounded-md bg-muted">
                <FallbackImage
                  urls={previewUrls}
                  alt={previewItem.imageAlt || previewItem.title}
                  className="max-h-[70vh] w-auto max-w-full object-contain"
                  placeholderClassName="flex h-48 w-full flex-col items-center justify-center gap-2 p-4 text-center"
                />
              </div>
              {previewItem.snippet ? (
                <p className="text-start text-xs text-muted-foreground">{previewItem.snippet}</p>
              ) : null}
              {previewItem.pageUrl && isSafeHttpUrl(previewItem.pageUrl) ? (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openExternal(previewItem.pageUrl)}
                  >
                    <ExternalLinkIcon className="size-3.5" />
                    {t("chat.imageSearchOpenSource")}
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

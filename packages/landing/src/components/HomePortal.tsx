import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, Eye, EyeOff, Pause, Play } from "lucide-react";
import { slides, type CanvasShot, type Slide } from "../data/slides";
import { preloadCarouselThemes, setCarouselTheme } from "../lib/carousel-theme";
import { BROWSER_APP_URL } from "../lib/urls";
import { cn } from "../lib/utils";
import type { TranslationKey } from "../i18n";

const AUTOPLAY_INTERVAL_MS = 7000;

interface HomePortalProps {
  t: (key: TranslationKey) => string;
  purePreview: boolean;
  onPurePreviewChange: (next: boolean) => void;
  onActiveWorldChange: (worldId: string | null) => void;
}

function VideoMedia({
  src,
  poster,
  active,
  priority,
  objectClass,
}: {
  src: string;
  poster: string;
  active: boolean;
  priority: boolean;
  objectClass?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (active) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [active]);

  return (
    <video
      ref={videoRef}
      src={src}
      poster={poster}
      preload={priority || active ? "metadata" : "none"}
      loop
      muted
      playsInline
      className={cn(
        "h-full w-full object-cover",
        objectClass ?? "object-center",
      )}
    />
  );
}

function ShotFrame({
  shot,
  active,
  priority,
  staggerIndex,
  alt,
}: {
  shot: CanvasShot;
  active: boolean;
  priority: boolean;
  staggerIndex: number;
  alt: string;
}) {
  return (
    <div
      style={{
        transitionDelay: active ? `${staggerIndex * 90}ms` : "0ms",
      }}
      className={cn(
        "portal-canvas-shot absolute overflow-hidden rounded-2xl border border-foreground/12 shadow-[0_24px_70px_-20px_rgba(0,0,0,0.45)]",
        shot.aspectClass,
        shot.frameClass,
        active ? "translate-y-0 opacity-100" : "translate-y-4 opacity-0",
      )}
    >
      {shot.media.type === "video" ? (
        <VideoMedia
          src={shot.media.src}
          poster={shot.media.poster}
          active={active}
          priority={priority}
          objectClass={shot.objectClass}
        />
      ) : (
        <img
          src={shot.media.src}
          alt={alt}
          loading={priority ? "eager" : "lazy"}
          decoding="async"
          className={cn(
            "h-full w-full object-cover",
            shot.objectClass ?? "object-center",
          )}
        />
      )}
    </div>
  );
}

function WorldCanvasLayer({
  slide,
  active,
  priority,
  alt,
}: {
  slide: Slide;
  active: boolean;
  priority: boolean;
  alt: string;
}) {
  return (
    <div
      aria-hidden={!active}
      className={cn(
        "portal-canvas-layer pointer-events-none absolute inset-0",
        active
          ? "scale-100 opacity-100 blur-0"
          : "scale-[0.975] opacity-0 blur-[6px]",
      )}
    >
      <div
        className="absolute inset-0 opacity-45"
        style={{
          background: `radial-gradient(ellipse 68% 54% at 50% 45%, ${slide.accentColor}26 0%, transparent 72%)`,
        }}
      />
      <div className="relative mx-auto h-full w-full max-w-[1680px]">
        {slide.shots.map((shot, idx) => (
          <ShotFrame
            key={shot.id}
            shot={shot}
            active={active}
            priority={priority}
            staggerIndex={idx}
            alt={alt}
          />
        ))}
      </div>
    </div>
  );
}

export function HomePortal({
  t,
  purePreview,
  onPurePreviewChange,
  onActiveWorldChange,
}: HomePortalProps) {
  const [initialIndex] = useState(() =>
    Math.floor(Math.random() * slides.length),
  );
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [autoplay, setAutoplay] = useState(true);
  const [lockedPreview, setLockedPreview] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);

  const effectivePreview = lockedPreview || spaceHeld;
  const activeSlide = slides[activeIndex];

  useEffect(() => {
    preloadCarouselThemes(slides.map((s) => s.theme));
  }, []);

  useEffect(() => {
    if (effectivePreview !== purePreview) {
      onPurePreviewChange(effectivePreview);
    }
  }, [effectivePreview, onPurePreviewChange, purePreview]);

  useEffect(() => {
    onActiveWorldChange(activeSlide.id);
  }, [activeSlide.id, onActiveWorldChange]);

  useEffect(() => {
    return () => {
      onPurePreviewChange(false);
      onActiveWorldChange(null);
    };
  }, [onActiveWorldChange, onPurePreviewChange]);

  const goToSlide = useCallback((index: number) => {
    const next = ((index % slides.length) + slides.length) % slides.length;
    setActiveIndex(next);
    setCarouselTheme(slides[next].theme);
  }, []);

  useEffect(() => {
    setCarouselTheme(slides[initialIndex].theme);
  }, [initialIndex]);

  useEffect(() => {
    if (!autoplay || effectivePreview) return;
    const timer = setTimeout(() => {
      const next = (activeIndex + 1) % slides.length;
      setActiveIndex(next);
      setCarouselTheme(slides[next].theme);
    }, AUTOPLAY_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [activeIndex, autoplay, effectivePreview]);

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        tag === "BUTTON" ||
        tag === "A" ||
        target.isContentEditable
      );
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "ArrowRight") {
        goToSlide(activeIndex + 1);
        return;
      }
      if (event.key === "ArrowLeft") {
        goToSlide(activeIndex - 1);
        return;
      }
      if (event.key === "Escape" && lockedPreview) {
        setLockedPreview(false);
        return;
      }
      if (event.code === "Space" && !event.repeat && !isEditableTarget(event.target)) {
        event.preventDefault();
        setSpaceHeld(true);
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        setSpaceHeld(false);
      }
    };

    const handleBlur = () => {
      setSpaceHeld(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, [activeIndex, goToSlide, lockedPreview]);

  return (
    <section className="portal-canvas-bg relative h-dvh w-full overflow-hidden">
      <div className="portal-canvas-grid pointer-events-none absolute inset-0" />

      <div className="absolute inset-0">
        {slides.map((slide, idx) => (
          <WorldCanvasLayer
            key={slide.id}
            slide={slide}
            active={idx === activeIndex}
            priority={idx === initialIndex}
            alt={t(slide.titleKey)}
          />
        ))}
      </div>

      <div
        aria-hidden="true"
        className={cn(
          "portal-blur pointer-events-none absolute inset-0 transition-opacity duration-700",
          effectivePreview ? "opacity-0" : "opacity-100",
        )}
      />

      <div
        aria-hidden="true"
        className={cn(
          "portal-scrim pointer-events-none absolute inset-0 transition-opacity duration-700",
          effectivePreview ? "opacity-0" : "opacity-100",
        )}
      />

      <div
        inert={effectivePreview || undefined}
        aria-hidden={effectivePreview || undefined}
        className={cn(
          "relative z-10 flex h-full w-full flex-col items-center justify-center px-6 pb-24 pt-20 text-center transition-all duration-700",
          effectivePreview
            ? "pointer-events-none scale-[0.985] opacity-0"
            : "scale-100 opacity-100",
        )}
      >
        <h1 className="text-6xl font-bold tracking-tight text-foreground sm:text-7xl md:text-8xl">
          {t("hero.title")}
        </h1>

        <p className="mt-4 max-w-xl text-balance text-base font-medium text-foreground/85 sm:text-lg md:text-xl">
          {t("hero.tagline")}
        </p>

        <div className="mt-8 flex flex-col items-center gap-3">
          <a
            href={BROWSER_APP_URL}
            rel="noopener noreferrer"
            className="group inline-flex h-12 items-center justify-center gap-2 rounded-full bg-primary px-8 text-base font-medium text-primary-foreground shadow-lg transition-all hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/60"
          >
            <span>{t("hero.enterWorld")}</span>
            <ArrowRight className="size-4 transition-transform duration-200 group-hover:translate-x-0.5" />
          </a>

          <p className="text-xs text-foreground/65">
            {t("hero.browserHint")}
          </p>

          <div className="relative mt-1 flex items-center gap-3 text-sm text-foreground/75">
            <span className="group/desktop inline-flex">
              <Link
                to="/download"
                aria-describedby="desktop-edition-tooltip"
                className="underline-offset-4 transition-colors hover:text-foreground hover:underline"
              >
                {t("hero.downloadDesktop")}
              </Link>
              <span
                id="desktop-edition-tooltip"
                role="tooltip"
                className="portal-menu pointer-events-none absolute left-1/2 top-full z-30 mt-2.5 w-64 max-w-[calc(100vw-2rem)] -translate-x-1/2 translate-y-1 rounded-xl border border-border/70 px-3 py-2 text-center text-xs leading-relaxed text-foreground/85 opacity-0 shadow-lg backdrop-blur-md transition-all duration-200 group-hover/desktop:translate-y-0 group-hover/desktop:opacity-100 group-focus-within/desktop:translate-y-0 group-focus-within/desktop:opacity-100"
              >
                {t("hero.desktopTooltip")}
              </span>
            </span>
            <span aria-hidden="true" className="text-foreground/35">
              ·
            </span>
            <Link
              to="/explore"
              className="underline-offset-4 transition-colors hover:text-foreground hover:underline"
            >
              {t("hero.exploreSpaces")}
            </Link>
          </div>
        </div>
      </div>

      <div className="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex flex-col items-center gap-2 px-4">
        <p
          key={activeSlide.id}
          className={cn(
            "portal-caption-pill animate-caption-in max-w-[calc(100vw-2rem)] truncate rounded-full border border-border/50 px-3.5 py-1 text-xs text-foreground/85 backdrop-blur-md sm:max-w-md",
            effectivePreview ? "opacity-90" : "opacity-100",
          )}
        >
          {t(activeSlide.captionKey)}
        </p>

        <div className="portal-dock pointer-events-auto flex max-w-full items-center gap-1 rounded-full border border-border/60 p-1.5 shadow-lg backdrop-blur-md">
          <div
            role="tablist"
            aria-label={t("showcase.switcherLabel")}
            className="flex min-w-0 items-center gap-1"
          >
            {slides.map((slide, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={slide.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => goToSlide(idx)}
                  className={cn(
                    "relative flex items-center gap-1.5 overflow-hidden rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors sm:gap-2 sm:px-3.5 sm:text-sm",
                    isActive
                      ? "bg-foreground/12 text-foreground"
                      : "text-foreground/65 hover:bg-foreground/6 hover:text-foreground",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: slide.accentColor,
                      boxShadow: isActive ? `0 0 8px ${slide.accentColor}` : "none",
                    }}
                  />
                  <span className="truncate">{t(slide.titleKey)}</span>
                  {isActive && autoplay && !effectivePreview && (
                    <span
                      key={`${slide.id}-${activeIndex}`}
                      aria-hidden="true"
                      className="animate-showcase-progress absolute inset-x-3.5 bottom-0.5 h-[1.5px] origin-left rounded-full opacity-40"
                      style={{
                        backgroundColor: slide.accentColor,
                        animationDuration: `${AUTOPLAY_INTERVAL_MS}ms`,
                      }}
                    />
                  )}
                </button>
              );
            })}
          </div>

          <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border/70" />

          <button
            type="button"
            onClick={() => setAutoplay((v) => !v)}
            aria-label={autoplay ? t("showcase.pause") : t("showcase.play")}
            title={autoplay ? t("showcase.pause") : t("showcase.play")}
            className="flex size-8 shrink-0 items-center justify-center rounded-full text-foreground/70 transition-colors hover:bg-foreground/10 hover:text-foreground"
          >
            {autoplay ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => setLockedPreview((v) => !v)}
            aria-pressed={effectivePreview}
            aria-label={
              effectivePreview ? t("showcase.exitPreview") : t("showcase.purePreview")
            }
            title={
              effectivePreview ? t("showcase.exitPreview") : t("showcase.purePreview")
            }
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-full transition-colors",
              effectivePreview
                ? "bg-primary text-primary-foreground"
                : "text-foreground/70 hover:bg-foreground/10 hover:text-foreground",
            )}
          >
            {effectivePreview ? (
              <EyeOff className="size-3.5" />
            ) : (
              <Eye className="size-3.5" />
            )}
          </button>
        </div>
      </div>
    </section>
  );
}

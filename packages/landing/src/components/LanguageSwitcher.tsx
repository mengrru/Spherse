import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Globe } from "lucide-react";
import { SUPPORTED_LOCALES, type Locale } from "@spherse/i18n";
import type { TranslationKey } from "../i18n";
import { cn } from "../lib/utils";

const LANG_LABELS: Record<Locale, TranslationKey> = {
  "zh-CN": "lang.zhCN",
  "zh-TW": "lang.zhTW",
  en: "lang.en",
};

interface LanguageSwitcherProps {
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  t: (key: TranslationKey) => string;
}

export function LanguageSwitcher({
  locale,
  onLocaleChange,
  t,
}: LanguageSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("lang.switch")}
        className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-sm text-foreground/80 transition-colors hover:bg-foreground/8 hover:text-foreground"
      >
        <Globe className="size-3.5 shrink-0" />
        <span>{t(LANG_LABELS[locale])}</span>
        <ChevronDown
          className={cn(
            "size-3 shrink-0 opacity-70 transition-transform duration-200",
            open && "rotate-180",
          )}
        />
      </button>

      {open && (
        <div
          role="menu"
          className="portal-menu absolute end-0 top-full z-40 mt-2 min-w-[6.75rem] rounded-xl border border-border/70 p-1 shadow-lg backdrop-blur-md"
        >
          {SUPPORTED_LOCALES.map((lang) => {
            const active = locale === lang;
            return (
              <button
                key={lang}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  onLocaleChange(lang);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-start text-sm transition-colors",
                  active
                    ? "bg-primary/15 font-medium text-foreground"
                    : "text-foreground/75 hover:bg-foreground/8 hover:text-foreground",
                )}
              >
                <span>{t(LANG_LABELS[lang])}</span>
                {active && <Check className="size-3.5 shrink-0 text-primary" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

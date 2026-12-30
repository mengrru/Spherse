import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { cases } from "../data/cases";
import { sampleUrl } from "../lib/sample";
import { BROWSER_APP_URL } from "../lib/urls";
import { Lightbox } from "./Lightbox";
import type { TranslationKey } from "../i18n";

interface CasesPageProps {
  t: (key: TranslationKey) => string;
}

export function CasesPage({ t }: CasesPageProps) {
  const [active, setActive] = useState<{ src: string; alt: string } | null>(null);

  return (
    <>
      <div className="mx-auto w-full max-w-5xl px-6 py-10">
        <div className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              {t("cases.pageTitle")}
            </h1>
            <p className="text-sm text-muted-foreground">{t("cases.pageSubtitle")}</p>
          </div>
          <a
            href={BROWSER_APP_URL}
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 self-start rounded-full bg-primary px-4 py-2 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 sm:self-auto"
          >
            <span>{t("hero.enterWorld")}</span>
            <ArrowUpRight className="size-3.5" />
          </a>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          {cases.map((item) => {
            const href = sampleUrl(item.zipFile);
            return (
              <article
                key={item.id}
                className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
              >
                <button
                  type="button"
                  onClick={() => setActive({ src: item.screenshot, alt: t(item.titleKey) })}
                  className="block w-full cursor-zoom-in"
                  aria-label={t("cases.viewLarger")}
                >
                  <img
                    src={item.screenshot}
                    alt={t(item.titleKey)}
                    className="aspect-[16/10] w-full object-cover"
                    loading="lazy"
                  />
                </button>
                <div className="flex flex-1 flex-col gap-2 p-4">
                  <h2 className="text-sm font-medium text-foreground">{t(item.titleKey)}</h2>
                  <p className="flex-1 text-xs text-muted-foreground">{t(item.descKey)}</p>
                  {href ? (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1 inline-flex items-center justify-center rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                    >
                      {t("cases.download")}
                    </a>
                  ) : (
                    <span
                      aria-disabled
                      className="mt-1 inline-flex items-center justify-center rounded-md bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground"
                    >
                      {t("cases.download")}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </div>
      {active && (
        <Lightbox src={active.src} alt={active.alt} onClose={() => setActive(null)} />
      )}
    </>
  );
}

import { Link, useLocation } from "react-router";
import type { Locale } from "@spherse/i18n";
import { GITHUB_REPO_URL } from "../lib/urls";
import { cn } from "../lib/utils";
import { LanguageSwitcher } from "./LanguageSwitcher";
import type { TranslationKey } from "../i18n";

interface HeaderProps {
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  t: (key: TranslationKey) => string;
  overlay?: boolean;
  hidden?: boolean;
}

export function Header({
  locale,
  onLocaleChange,
  t,
  overlay = false,
  hidden = false,
}: HeaderProps) {
  const location = useLocation();
  const isDocsArticle = /^\/docs\/.+/.test(location.pathname);

  const navLinks = (
    <>
      {!overlay && (
        <Link
          to="/"
          className="whitespace-nowrap text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          {t("nav.home")}
        </Link>
      )}
      <Link
        to="/explore"
        className={cn(
          "whitespace-nowrap text-sm transition-colors hover:text-foreground",
          overlay ? "text-foreground/80" : "text-muted-foreground",
        )}
      >
        {t("nav.explore")}
      </Link>
      <Link
        to="/download"
        className={cn(
          "whitespace-nowrap text-sm transition-colors hover:text-foreground",
          overlay ? "text-foreground/80" : "text-muted-foreground",
        )}
      >
        {t("nav.download")}
      </Link>
      <Link
        to="/docs"
        className={cn(
          "whitespace-nowrap text-sm transition-colors hover:text-foreground",
          overlay ? "text-foreground/80" : "text-muted-foreground",
        )}
      >
        {t("nav.docs")}
      </Link>
      <a
        href={GITHUB_REPO_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(
          "whitespace-nowrap text-sm transition-colors hover:text-foreground",
          overlay ? "text-foreground/80" : "text-muted-foreground",
        )}
      >
        GitHub
      </a>
      <LanguageSwitcher locale={locale} onLocaleChange={onLocaleChange} t={t} />
    </>
  );

  if (overlay) {
    return (
      <header
        inert={hidden || undefined}
        aria-hidden={hidden || undefined}
        className={cn(
          "portal-header pointer-events-none fixed inset-x-0 top-0 z-30 flex items-center justify-center px-3 py-4 transition-opacity duration-500 sm:justify-end sm:px-6",
          hidden ? "opacity-0" : "opacity-100",
        )}
      >
        <nav
          aria-label={t("nav.primary")}
          className={cn(
            "portal-dock flex max-w-full items-center gap-2.5 rounded-full border border-border/60 px-3 py-1.5 shadow-sm backdrop-blur-md sm:gap-4 sm:px-4",
            hidden ? "pointer-events-none" : "pointer-events-auto",
          )}
        >
          {navLinks}
        </nav>
      </header>
    );
  }

  return (
    <header
      className={cn(
        "flex items-center px-4 py-3 sm:px-6",
        !isDocsArticle && "justify-center sm:justify-end",
      )}
    >
      {isDocsArticle && (
        <Link
          to="/docs"
          className="inline-flex items-center gap-1 whitespace-nowrap text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          ← {t("docs.backToList")}
        </Link>
      )}
      <nav
        aria-label={t("nav.primary")}
        className={cn(
          "flex items-center gap-3 sm:gap-4",
          isDocsArticle && "ms-auto",
        )}
      >
        {navLinks}
      </nav>
    </header>
  );
}

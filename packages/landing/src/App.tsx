import { lazy, Suspense, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router";
import type { Locale } from "@spherse/i18n";
import { useLandingI18n, type TranslationKey } from "./i18n";
import { Header } from "./components/Header";
import { HomePortal } from "./components/HomePortal";
import { Footer } from "./components/Footer";
import { cn } from "./lib/utils";

const CasesPage = lazy(() =>
  import("./components/CasesPage").then((m) => ({ default: m.CasesPage })),
);
const DocsPage = lazy(() =>
  import("./components/DocsPage").then((m) => ({ default: m.DocsPage })),
);
const DocsArticlePage = lazy(() =>
  import("./components/DocsArticlePage").then((m) => ({ default: m.DocsArticlePage })),
);
const DownloadPage = lazy(() =>
  import("./components/DownloadPage").then((m) => ({ default: m.DownloadPage })),
);

function AppShell({
  locale,
  onLocaleChange,
  t,
}: {
  locale: Locale;
  onLocaleChange: (next: Locale) => void;
  t: (key: TranslationKey) => string;
}) {
  const location = useLocation();
  const isHome = location.pathname === "/";
  const [purePreview, setPurePreview] = useState(false);
  const [activeWorldId, setActiveWorldId] = useState<string | null>(null);

  return (
    <div
      data-landing-root
      data-portal-world={isHome && activeWorldId ? activeWorldId : undefined}
      className={cn(
        "flex flex-col bg-background",
        isHome ? "h-dvh overflow-hidden" : "min-h-full",
      )}
    >
      <Header
        locale={locale}
        onLocaleChange={onLocaleChange}
        t={t}
        overlay={isHome}
        hidden={isHome && purePreview}
      />

      <main className="flex-1">
        <Routes>
          <Route
            path="/"
            element={
              <HomePortal
                t={t}
                purePreview={purePreview}
                onPurePreviewChange={setPurePreview}
                onActiveWorldChange={setActiveWorldId}
              />
            }
          />
          <Route
            path="/explore"
            element={
              <Suspense fallback={null}>
                <CasesPage t={t} />
              </Suspense>
            }
          />
          <Route
            path="/download"
            element={
              <Suspense fallback={null}>
                <DownloadPage t={t} />
              </Suspense>
            }
          />
          <Route
            path="/docs"
            element={
              <Suspense fallback={null}>
                <DocsPage t={t} locale={locale} />
              </Suspense>
            }
          />
          <Route
            path="/docs/:docId"
            element={
              <Suspense fallback={null}>
                <DocsArticlePage t={t} locale={locale} />
              </Suspense>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>

      {!isHome && <Footer />}
    </div>
  );
}

export function App() {
  const { locale, setLocale, t } = useLandingI18n();

  return (
    <BrowserRouter>
      <AppShell locale={locale} onLocaleChange={setLocale} t={t} />
    </BrowserRouter>
  );
}

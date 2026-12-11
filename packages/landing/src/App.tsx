import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route, Navigate, Link } from "react-router";
import { useLandingI18n } from "./i18n";
import { Header } from "./components/Header";
import { Hero } from "./components/Hero";
import { Carousel } from "./components/Carousel";
import { Footer } from "./components/Footer";
import { FeatureCards } from "./components/FeatureCards";
import { UpcomingFeatures } from "./components/UpcomingFeatures";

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

export function App() {
  const { locale, setLocale, t } = useLandingI18n();

  return (
    <BrowserRouter>
      <div data-landing-root className="flex min-h-full flex-col bg-background">
        <Header locale={locale} onLocaleChange={setLocale} t={t} />

        <main className="flex-1">
          <Routes>
            <Route
              path="/"
              element={
                <>
                  <Hero t={t} />
                  <Carousel />
                  <div className="flex justify-center pb-10">
                    <Link
                      to="/explore"
                      className="inline-flex items-center gap-1.5 rounded-md border border-border px-4 py-2 text-sm text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
                    >
                      {t("home.moreCases")} →
                    </Link>
                  </div>
                  <FeatureCards t={t} />
                  <UpcomingFeatures t={t} />
                </>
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

        <Footer />
      </div>
    </BrowserRouter>
  );
}

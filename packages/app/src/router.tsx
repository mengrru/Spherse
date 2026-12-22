import { createElement, Suspense, type ComponentType } from "react";
import { createHashRouter, Navigate } from "react-router";
import { App } from "./App";
import { DelayedFallback } from "./components/DelayedFallback";
import { GlobalErrorBoundary } from "./components/GlobalErrorBoundary";
import { ChatPage } from "./pages/ChatPage";
import { OnboardingPage } from "./pages/OnboardingPage";
import { lazyWithRetry } from "./lib/lazy-with-retry";
import {
  getPreloadedComponent,
  loadBrowserPage,
  loadContentBrowserPage,
  loadProjectScope,
  loadWelcomePage,
} from "./route-preload";

function lazyElement(loader: () => Promise<{ default: ComponentType }>) {
  const LazyComponent = lazyWithRetry(loader);
  function PreloadAwareRoute() {
    const Preloaded = getPreloadedComponent(loader);
    if (Preloaded) return createElement(Preloaded);
    return createElement(
      Suspense,
      { fallback: createElement(DelayedFallback) },
      createElement(LazyComponent),
    );
  }
  return createElement(PreloadAwareRoute);
}

export const router = createHashRouter([
  {
    path: "/",
    element: <App />,
    errorElement: <GlobalErrorBoundary />,
    children: [
      {
        index: true,
        element: <OnboardingPage />,
      },
      {
        path: "project/:projectId",
        element: lazyElement(loadProjectScope),
        children: [
          {
            index: true,
            element: lazyElement(loadWelcomePage),
          },
          {
            path: "chat/:sessionId",
            element: <ChatPage />,
          },
          {
            path: "content",
            element: lazyElement(loadContentBrowserPage),
          },
          {
            path: "browser",
            element: lazyElement(loadBrowserPage),
          },
        ],
      },
      {
        path: "*",
        element: <Navigate to="/" replace />,
      },
    ],
  },
]);

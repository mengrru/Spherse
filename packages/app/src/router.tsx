import { createElement, Suspense, useState } from "react";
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
  type ModuleLoader,
} from "./route-preload";

export function createLazyRouteElement(loader: ModuleLoader) {
  const LazyComponent = lazyWithRetry(loader);
  function PreloadAwareRoute() {
    const [{ Component }] = useState(() => ({
      Component: getPreloadedComponent(loader),
    }));
    if (Component) return createElement(Component);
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
        element: createLazyRouteElement(loadProjectScope),
        children: [
          {
            index: true,
            element: createLazyRouteElement(loadWelcomePage),
          },
          {
            path: "chat/:sessionId",
            element: <ChatPage />,
          },
          {
            path: "content",
            element: createLazyRouteElement(loadContentBrowserPage),
          },
          {
            path: "browser",
            element: createLazyRouteElement(loadBrowserPage),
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

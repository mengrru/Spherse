import { createElement, Suspense, type ComponentType } from "react";
import { createHashRouter, Navigate } from "react-router";
import { App } from "./App";
import { GlobalErrorBoundary } from "./components/GlobalErrorBoundary";
import { OnboardingPage } from "./pages/OnboardingPage";
import { lazyWithRetry } from "./lib/lazy-with-retry";

function lazyElement(loader: () => Promise<{ default: ComponentType }>) {
  const Component = lazyWithRetry(loader);
  return createElement(Suspense, { fallback: null }, createElement(Component));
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
        element: lazyElement(() =>
          import("./layouts/ProjectScope").then((m) => ({ default: m.ProjectScope })),
        ),
        children: [
          {
            index: true,
            element: lazyElement(() =>
              import("./pages/WelcomePagePage").then((m) => ({ default: m.WelcomePagePage })),
            ),
          },
          {
            path: "chat/:sessionId",
            element: lazyElement(() =>
              import("./pages/ChatPage").then((m) => ({ default: m.ChatPage })),
            ),
          },
          {
            path: "content",
            element: lazyElement(() =>
              import("./pages/ContentBrowserPage").then((m) => ({
                default: m.ContentBrowserPage,
              })),
            ),
          },
          {
            path: "browser",
            element: lazyElement(() =>
              import("./pages/BrowserPage").then((m) => ({ default: m.BrowserPage })),
            ),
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

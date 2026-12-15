import { useEffect } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router";
import { DEFAULT_LOCALE, translate } from "@spherse/i18n";
import { useSettingsStore } from "../stores/settings-store";

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function formatRouteErrorDetail(error: unknown): string {
  if (error == null) return "";
  if (isRouteErrorResponse(error)) {
    const status = [String(error.status), error.statusText].filter(Boolean).join(" ");
    const detail = error.data ? `: ${typeof error.data === "string" ? error.data : safeJsonStringify(error.data)}` : "";
    return `${status}${detail}`.trim();
  }
  if (error instanceof Error) {
    const header = error.message ? `${error.name}: ${error.message}` : error.name;
    if (!error.stack) return header;
    const lines = error.stack.split("\n");
    const stackLines = lines[0]?.trim() === header ? lines.slice(1, 6) : lines.slice(0, 6);
    return stackLines.length > 0 ? `${header}\n${stackLines.join("\n")}` : header;
  }
  if (typeof error === "string") return error;
  return safeJsonStringify(error);
}

export function GlobalErrorBoundary() {
  const error = useRouteError();
  const locale = useSettingsStore((s) => s.locale) ?? DEFAULT_LOCALE;
  const errorDetail = formatRouteErrorDetail(error);

  useEffect(() => {
    console.error("[GlobalErrorBoundary]", error);
  }, [error]);

  const handleGoHome = () => {
    const homeUrl = `${window.location.pathname}${window.location.search}#/`;
    if (window.location.hash !== "" && window.location.hash !== "#/") {
      try {
        window.history.replaceState(null, "", homeUrl);
      } catch {
        window.location.replace(homeUrl);
      }
    }
    window.location.reload();
  };

  return (
    <div data-app-root className="flex h-dvh flex-col items-center justify-center gap-4 bg-background p-8 text-center text-foreground">
      <h1 className="text-xl font-semibold">{translate(locale, "error.unexpectedTitle")}</h1>
      <p className="text-sm text-muted-foreground">{translate(locale, "error.unexpectedMessage")}</p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          {translate(locale, "error.reload")}
        </button>
        <button
          type="button"
          onClick={handleGoHome}
          className="rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-accent"
        >
          {translate(locale, "error.goHome")}
        </button>
      </div>
      {errorDetail && (
        <details className="mt-2 w-full max-w-md text-start text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none text-center hover:text-foreground">
            {translate(locale, "error.details")}
          </summary>
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-muted p-3 font-mono text-[0.6875rem] text-foreground">
            {errorDetail}
          </pre>
        </details>
      )}
    </div>
  );
}

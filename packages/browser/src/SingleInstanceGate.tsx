import { useState } from "react";
import { DEFAULT_LOCALE, normalizeLocale, translate, type Locale } from "@spherse/i18n";
import { Button } from "@spherse/app/ui/button";
import { storageKeyScope } from "./storage-scope.js";

function mapLanguagePrefix(raw: string): Locale | null {
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (lower.startsWith("zh-tw") || lower.startsWith("zh-hk") || lower.startsWith("zh-hant")) {
    return "zh-TW";
  }
  if (lower.startsWith("zh")) return "zh-CN";
  if (lower.startsWith("en")) return "en";
  return null;
}

function resolveInitialLocale(): Locale {
  try {
    const raw = localStorage.getItem(`spherse:prefs${storageKeyScope()}`);
    if (raw) {
      const stored = JSON.parse(raw) as { locale?: unknown };
      if (typeof stored?.locale === "string") {
        return mapLanguagePrefix(stored.locale) ?? normalizeLocale(stored.locale);
      }
    }
  } catch {
    void 0;
  }
  return DEFAULT_LOCALE;
}

export interface SingleInstanceGateProps {
  readonly mode: "blocked" | "taken-over";
  readonly onTakeover: () => Promise<boolean>;
  readonly onRetry?: () => Promise<boolean>;
}

export function SingleInstanceGate({ mode, onTakeover, onRetry }: SingleInstanceGateProps) {
  const [locale] = useState<Locale>(() => resolveInitialLocale());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const handleTakeover = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const ok = await onTakeover();
      if (!ok) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async (): Promise<void> => {
    if (busy || !onRetry) return;
    setBusy(true);
    setFailed(false);
    try {
      const ok = await onRetry();
      if (!ok) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const isTakenOver = mode === "taken-over";

  return (
    <div className="fixed inset-0 flex items-center justify-center bg-background px-6 text-foreground">
      <div className="w-full max-w-sm text-center">
        <h1 className="mb-3 text-xl font-semibold">
          {translate(
            locale,
            isTakenOver ? "browser-instance.takenOverTitle" : "browser-instance.blockedTitle",
          )}
        </h1>
        <p className="mb-6 text-sm text-muted-foreground">
          {translate(
            locale,
            isTakenOver ? "browser-instance.takenOverBody" : "browser-instance.blockedBody",
          )}
        </p>
        {failed && (
          <p className="mb-4 text-sm text-destructive" role="alert">
            {translate(locale, "browser-instance.takeoverFailed")}
          </p>
        )}
        <div className="flex justify-center gap-3">
          <Button disabled={busy} onClick={() => void handleTakeover()}>
            {busy
              ? translate(locale, "browser-instance.takingOver")
              : translate(
                  locale,
                  isTakenOver ? "browser-instance.reopenHere" : "browser-instance.takeover",
                )}
          </Button>
          {!isTakenOver && onRetry && (
            <Button variant="outline" disabled={busy} onClick={() => void handleRetry()}>
              {translate(locale, "browser-instance.retry")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

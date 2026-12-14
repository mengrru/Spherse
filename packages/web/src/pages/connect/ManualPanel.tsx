import { useId, useState } from "react";
import { useI18n } from "@spherse/i18n/react";
import { ArrowLeftIcon, EyeIcon, EyeOffIcon, XIcon } from "lucide-react";
import { Button } from "@spherse/app/ui/button";
import { Input } from "@spherse/app/ui/input";
import { Field, FieldError, FieldLabel } from "@spherse/app/ui/field";
import type { ConnectPayload } from "@spherse/app/connect-payload";
import {
  baseUrlErrorTranslationKey,
  validateConnectBaseUrl,
} from "./connect-validation";

export function ManualPanel({
  baseUrl,
  token,
  submitting,
  onBaseUrlChange,
  onTokenChange,
  onBack,
  onSubmit,
}: {
  baseUrl: string;
  token: string;
  submitting: boolean;
  onBaseUrlChange: (value: string) => void;
  onTokenChange: (value: string) => void;
  onBack: () => void;
  onSubmit: (conn: ConnectPayload) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const [baseUrlTouched, setBaseUrlTouched] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [showToken, setShowToken] = useState(false);

  const trimmedBaseUrl = baseUrl.trim();
  const trimmedToken = token.trim();
  const baseUrlValidation = trimmedBaseUrl !== "" ? validateConnectBaseUrl(trimmedBaseUrl) : null;
  const showBaseUrlError = (baseUrlTouched || submitAttempted) && baseUrlValidation !== null && !baseUrlValidation.ok;
  const baseUrlErrorMessage =
    showBaseUrlError && baseUrlValidation && !baseUrlValidation.ok
      ? t(baseUrlErrorTranslationKey(baseUrlValidation.reason))
      : null;

  const canSubmit = trimmedBaseUrl !== "" && trimmedToken !== "" && !submitting;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitAttempted(true);
    if (!canSubmit) return;
    const validation = validateConnectBaseUrl(trimmedBaseUrl);
    if (!validation.ok) return;
    void onSubmit({ baseUrl: validation.normalizedUrl, token: trimmedToken });
  };

  return (
    <form noValidate onSubmit={handleSubmit} className="flex w-full max-w-sm flex-col gap-4">
      <ClearableField
        label={t("mobile-connect.baseUrl")}
        value={baseUrl}
        onChange={onBaseUrlChange}
        onBlur={() => setBaseUrlTouched(true)}
        placeholder="https://example.trycloudflare.com"
        type="url"
        inputMode="url"
        error={baseUrlErrorMessage}
      />
      <ClearableField
        label={t("mobile-connect.token")}
        value={token}
        onChange={onTokenChange}
        type={showToken ? "text" : "password"}
        autoComplete="off"
        toggleVisibility={{
          visible: showToken,
          onToggle: () => setShowToken((v) => !v),
          showLabel: t("mobile-connect.showToken"),
          hideLabel: t("mobile-connect.hideToken"),
        }}
      />
      <div className="flex gap-2">
        <Button type="button" variant="ghost" onClick={onBack} disabled={submitting}>
          <ArrowLeftIcon className="size-4" />
          {t("mobile-connect.back")}
        </Button>
        <Button type="submit" disabled={!canSubmit} className="flex-1">
          {submitting ? t("common.loading") : t("mobile-connect.connect")}
        </Button>
      </div>
    </form>
  );
}

function ClearableField({
  label,
  value,
  onChange,
  onBlur,
  placeholder,
  type = "text",
  inputMode,
  autoComplete,
  error,
  toggleVisibility,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  type?: "text" | "url" | "password";
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  autoComplete?: string;
  error?: string | null;
  toggleVisibility?: {
    visible: boolean;
    onToggle: () => void;
    showLabel: string;
    hideLabel: string;
  };
}) {
  const { t } = useI18n();
  const id = useId();
  const hasActions = Boolean(toggleVisibility) || value !== "";
  const paddingClass = toggleVisibility ? "pe-16" : "pe-9";

  return (
    <Field data-invalid={Boolean(error) || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="relative">
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder={placeholder}
          type={type}
          inputMode={inputMode}
          autoComplete={autoComplete}
          aria-invalid={Boolean(error) || undefined}
          className={`h-11 ${paddingClass} text-base`}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        {hasActions && (
          <div className="absolute end-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
            {toggleVisibility && (
              <button
                type="button"
                className="rounded-sm p-1 text-muted-foreground transition-colors hover:text-foreground"
                onClick={toggleVisibility.onToggle}
                aria-label={toggleVisibility.visible ? toggleVisibility.hideLabel : toggleVisibility.showLabel}
              >
                {toggleVisibility.visible ? (
                  <EyeOffIcon className="size-4" />
                ) : (
                  <EyeIcon className="size-4" />
                )}
              </button>
            )}
            {value !== "" && (
              <button
                type="button"
                className="rounded-sm p-1 text-muted-foreground transition-colors hover:text-foreground"
                onClick={() => onChange("")}
                aria-label={t("common.clear")}
              >
                <XIcon className="size-4" />
              </button>
            )}
          </div>
        )}
      </div>
      {error && <FieldError>{error}</FieldError>}
    </Field>
  );
}

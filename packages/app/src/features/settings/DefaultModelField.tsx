import { useState } from "react";
import {
  Combobox,
  ComboboxContent,
  ComboboxGroup,
  ComboboxGroupLabel,
  ComboboxIcon,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "../../components/ui/combobox";
import { Field, FieldLabel } from "../../components/ui/field";
import { useI18n } from "@spherse/i18n/react";
import { cn } from "@/lib/utils";
import type { ProviderConfig } from "./types";
import { SectionTitle } from "./SectionTitle";

export function DefaultModelField({
  providers,
  configured,
  value,
  onChange,
  showImageInputBadge = false,
}: {
  providers: Record<string, ProviderConfig>;
  configured: Record<string, boolean>;
  value: string;
  onChange: (value: string) => void;
  showImageInputBadge?: boolean;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");

  const configuredProviders = Object.entries(providers).filter(([id]) => configured[id]);

  const selectedModel = (() => {
    const slashIdx = value.indexOf("/");
    if (slashIdx < 0) return undefined;
    const providerId = value.slice(0, slashIdx);
    const modelId = value.slice(slashIdx + 1);
    const config = providers[providerId];
    return config?.models.find((m) => m.id === modelId);
  })();

  const selectedLabel = selectedModel?.name ?? (value || "");
  const selectedSupportsImageInput = Boolean(
    showImageInputBadge && selectedModel?.input?.includes("image"),
  );

  const lowerQuery = query.trim().toLowerCase();
  const filtered = configuredProviders
    .map(([id, config]) => {
      const providerMatch = config.name.toLowerCase().includes(lowerQuery);
      const models = providerMatch
        ? config.models
        : config.models.filter((m) => m.name.toLowerCase().includes(lowerQuery));
      return { id, config, models };
    })
    .filter((g) => g.models.length > 0);

  return (
    <Field>
      <SectionTitle as={FieldLabel}>{t("settings.models.defaultModel")}</SectionTitle>
      {configuredProviders.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("settings.models.configureFirst")}</p>
      ) : (
        <Combobox
          value={value || null}
          onValueChange={(v) => onChange((v as string) ?? "")}
          filter={null}
          defaultInputValue=""
          onInputValueChange={(input) => setQuery(input)}
          onOpenChange={(open) => { if (open) setQuery(""); }}
        >
          <ComboboxTrigger>
            <span className="flex min-w-0 flex-1 items-center gap-1.5 text-start">
              <span className={cn("min-w-0 truncate", !value && "text-muted-foreground")}>
                {value ? selectedLabel : t("settings.models.selectPlaceholder")}
              </span>
              {selectedSupportsImageInput && (
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[0.625rem] font-medium leading-none text-muted-foreground">
                  {t("settings.models.imageToImageBadge")}
                </span>
              )}
            </span>
            <ComboboxIcon />
          </ComboboxTrigger>
          <ComboboxContent>
            <ComboboxInput placeholder={t("settings.models.searchPlaceholder")} />
            <ComboboxList>
              {filtered.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                  {t("settings.models.noResults")}
                </p>
              ) : (
                filtered.map(({ id, config, models }) => (
                  <ComboboxGroup key={id}>
                    <ComboboxGroupLabel>{config.name}</ComboboxGroupLabel>
                    {models.map((m) => {
                      const supportsImageInput = Boolean(
                        showImageInputBadge && m.input?.includes("image"),
                      );
                      return (
                        <ComboboxItem key={`${id}/${m.id}`} value={`${id}/${m.id}`}>
                          <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                            <span className="min-w-0 truncate">{m.name}</span>
                            {supportsImageInput && (
                              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[0.625rem] font-medium leading-none text-muted-foreground">
                                {t("settings.models.imageToImageBadge")}
                              </span>
                            )}
                          </span>
                        </ComboboxItem>
                      );
                    })}
                  </ComboboxGroup>
                ))
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
      )}
    </Field>
  );
}

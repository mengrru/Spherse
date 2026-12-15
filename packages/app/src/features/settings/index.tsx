import { useEffect, useState, useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "../../components/ui/field";
import { NativeSelect, NativeSelectOption } from "../../components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../components/ui/tabs";
import { Switch } from "../../components/ui/switch";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useSettingsStore } from "../../stores/settings-store";
import { useAppUiStore } from "../../stores/app-ui-store";
import { useSettingsForm } from "./use-settings-form";
import type { GroupFormState } from "./use-settings-form";
import { type ModelSettingsApi } from "./types";
import { DefaultModelField } from "./DefaultModelField";
import { ThinkingLevelField } from "./ThinkingLevelField";
import { ModelProviderItem } from "./ModelProviderItem";
import { CloudProviderCard } from "./CloudProviderCard";
import { CustomProviderDialog } from "./CustomProviderDialog";
import { SectionTitle } from "./SectionTitle";
import { AdvancedSettings } from "./AdvancedSettings";
import { UpdateChecker } from "./UpdateChecker";
import { MobileAccessPanel } from "./MobileAccessPanel";
import { AccountPanel } from "./AccountPanel";
import { HelpPanel } from "./HelpPanel";
import { SUPPORTED_LOCALES, normalizeLocale } from "@spherse/i18n";
import { useI18n } from "@spherse/i18n/react";
import type { CustomProviderDef } from "@spherse/core";
import type { ThemeMode } from "../../lib/host-bridge";
import { InfoIcon, Plus, SearchIcon } from "lucide-react";
import { Tooltip, TooltipTrigger, TooltipContent } from "../../components/ui/tooltip";
import { useHostBridge } from "../../context/host-bridge-context";
import { useFeature } from "../../lib/use-feature";
import { useGlobalApiClient } from "../../lib/use-connection";
import { useDelayedLoading } from "../../hooks/use-delayed-loading";

const LOCALE_LABELS: Record<string, string> = {
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
  en: "English",
};

const VALID_SETTINGS_TABS = new Set(["models", "image", "general", "mobile", "account", "help", "about"]);

function resolveSettingsTab(
  candidate: string | null,
  mobileAccessEnabled: boolean,
  cloudAuthEnabled: boolean,
): string {
  const next = candidate ?? "models";
  if (!VALID_SETTINGS_TABS.has(next)) return "models";
  if (next === "mobile" && !mobileAccessEnabled) return "models";
  if (next === "account" && !cloudAuthEnabled) return "models";
  return next;
}

interface SettingsModalProps {
  onClose: () => void;
}

export function SettingsModal({ onClose }: SettingsModalProps) {
  const { t } = useI18n();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex h-[80dvh] max-h-[680px] flex-col sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{t("settings.title")}</DialogTitle>
        </DialogHeader>
        <SettingsTabs />
      </DialogContent>
    </Dialog>
  );
}

function ModelGroupTab({
  group,
  kind,
  loading = false,
  loadError,
  cloudAuthEnabled,
  onOpenAccountTab,
}: {
  group: GroupFormState;
  kind: "text" | "image";
  loading?: boolean;
  loadError: boolean;
  cloudAuthEnabled: boolean;
  onOpenAccountTab?: () => void;
}) {
  const { t } = useI18n();
  const bridge = useHostBridge();
  const showLoading = useDelayedLoading(loading);
  const [dialog, setDialog] = useState<{ mode: "add" } | { mode: "edit"; def: CustomProviderDef } | null>(null);
  const [providerQuery, setProviderQuery] = useState("");
  const providerEntries = useMemo(
    () =>
      Object.entries(group.providers).filter(
        ([, config]) => config.auth.type !== "cloud" || cloudAuthEnabled,
      ),
    [group.providers, cloudAuthEnabled],
  );
  const providerCount = providerEntries.length;
  const showProviderSearch = providerCount > 6;
  const filteredProviderEntries = useMemo(() => {
    if (!showProviderSearch) return providerEntries;
    const q = providerQuery.trim().toLowerCase();
    if (!q) return providerEntries;
    return providerEntries.filter(
      ([id, config]) =>
        config.name.toLowerCase().includes(q) ||
        id.toLowerCase().includes(q) ||
        config.models.some(
          (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q),
        ),
    );
  }, [providerEntries, providerQuery, showProviderSearch]);
  return (
    <>
      {loadError && (
        <p className="shrink-0 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {t("settings.models.loadFailed")}
        </p>
      )}
      <FieldGroup className="shrink-0">
        <DefaultModelField
          providers={group.providers}
          configured={group.configured}
          value={group.defaultModel}
          onChange={(model) => { void group.changeDefaultModel(model); }}
          showImageInputBadge={kind === "image"}
        />
        {kind === "text" && (
          <ThinkingLevelField
            value={group.thinkingLevel}
            onChange={(level) => { void group.changeThinkingLevel(level); }}
          />
        )}
      </FieldGroup>
      {kind === "text" && (
        <AdvancedSettings
          className="mt-3 shrink-0"
          sampling={group.sampling}
          onSetSampling={(value) => { void group.patchSampling(value); }}
        />
      )}
      <SectionTitle className={kind === "text" ? "mt-5 flex shrink-0 items-center gap-1.5" : "mt-5 shrink-0"}>
        {t("settings.models.providers")}
        {kind === "text" && (
          <Tooltip>
            <TooltipTrigger
              aria-label={t("settings.models.providersHintAria")}
              className="inline-flex cursor-help text-muted-foreground"
            >
              <InfoIcon className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent>
              <span>
                {t("settings.models.providersHintPre")}
                <a
                  className="text-background underline underline-offset-2"
                  href="https://platform.deepseek.com/api_keys"
                  onClick={(e) => {
                    e.preventDefault();
                    void bridge.openExternal("https://platform.deepseek.com/api_keys");
                  }}
                >
                  DeepSeek
                </a>
                {t("settings.models.providersHintPost")}
              </span>
            </TooltipContent>
          </Tooltip>
        )}
      </SectionTitle>
      {showProviderSearch && (
        <div className="relative mb-2 shrink-0">
          <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="ps-8"
            placeholder={t("settings.provider.searchPlaceholder")}
            value={providerQuery}
            onChange={(e) => setProviderQuery(e.target.value)}
          />
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {loading ? (
          showLoading ? (
            <p className="py-6 text-center text-sm text-muted-foreground animate-[sp-fade-in_130ms_ease-out_both] motion-reduce:animate-none">
              {t("common.loading")}
            </p>
          ) : null
        ) : filteredProviderEntries.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {t("settings.provider.noResults")}
          </p>
        ) : null}
        {!loading &&
          filteredProviderEntries.map(([id, config]) =>
          config.auth.type === "cloud" && onOpenAccountTab ? (
            <CloudProviderCard
              key={id}
              config={config}
              onOpenAccountTab={onOpenAccountTab}
            />
          ) : (
            <ModelProviderItem
              key={id}
              id={id}
              config={config}
              apiKey={group.apiKeys[id] ?? ""}
              configured={Boolean(group.configured[id])}
              onApiKeyChange={(value) => group.setApiKey(id, value)}
              onApiKeyCommit={(value) => group.commitApiKey(id, value)}
              onConnect={() => void group.connect(id)}
              onDisconnect={() => void group.disconnect(id)}
              onEdit={
                config.custom
                  ? () => {
                      const def = group.customProviders?.find((c) => c.id === id);
                      if (def) setDialog({ mode: "edit", def });
                    }
                  : undefined
              }
              onDelete={
                config.custom
                  ? () => { void group.removeCustomProvider?.(id); }
                  : undefined
              }
            />
          ),
        )}
      </div>
      {kind === "text" && (
        <Button variant="outline" className="mt-2 w-full shrink-0" onClick={() => setDialog({ mode: "add" })}>
          <Plus className="size-3.5" />
          {t("settings.provider.addCustom")}
        </Button>
      )}
      {kind === "text" && (
        <CustomProviderDialog
          open={dialog !== null}
          onClose={() => setDialog(null)}
          initial={dialog?.mode === "edit" ? dialog.def : undefined}
          onSubmit={(def) => {
            if (dialog?.mode === "edit") {
              void group.updateCustomProvider?.(dialog.def.id, def);
            } else {
              void group.addCustomProvider?.(def);
            }
            setDialog(null);
          }}
        />
      )}
    </>
  );
}

function SettingsTabs() {
  const { t } = useI18n();
  const bridge = useHostBridge();
  const globalClient = useGlobalApiClient();
  const locale = useSettingsStore((s) => s.locale);
  const changeLocale = useSettingsStore((s) => s.changeLocale);
  const theme = useSettingsStore((s) => s.theme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const debugToolsEnabled = useSettingsStore((s) => s.debugToolsEnabled);
  const setDebugToolsEnabled = useSettingsStore((s) => s.setDebugToolsEnabled);
  const tabsEnabled = useSettingsStore((s) => s.tabsEnabled);
  const setTabsEnabled = useSettingsStore((s) => s.setTabsEnabled);
  const closeToTray = useSettingsStore((s) => s.closeToTray);
  const setCloseToTray = useSettingsStore((s) => s.setCloseToTray);
  const mobileAccessFeature = useFeature("mobile-access");
  const desktopPrefsFeature = useFeature("desktop-prefs");
  const cloudAuthFeature = useFeature("cloud-auth");
  const mobileAccessEnabled = mobileAccessFeature && Boolean(bridge.mobile);
  const desktopPrefsEnabled = desktopPrefsFeature && Boolean(bridge.desktopPrefs);
  const cloudAuthEnabled = cloudAuthFeature && Boolean(bridge.auth);
  const modelSettingsApi = useMemo<ModelSettingsApi | null>(() => (globalClient ? {
    getModelSettings: globalClient.getModelSettings,
    updateModelSettings: globalClient.updateModelSettings,
    getSupportedProviders: globalClient.getSupportedProviders,
    getImageProviders: globalClient.getImageProviders,
  } : null), [globalClient]);
  const form = useSettingsForm(modelSettingsApi);
  const refreshSettings = form.refreshSettings;
  useEffect(() => {
    const auth = bridge.auth;
    if (!cloudAuthEnabled || !auth) return;
    return auth.onAuthStateChange((next) => {
      if (next.status === "signed-in" || next.status === "signed-out") {
        void refreshSettings();
      }
    });
  }, [bridge.auth, cloudAuthEnabled, refreshSettings]);
  const requestedTab = useAppUiStore((s) => s.settingsModalTab);
  const [tab, setTab] = useState(() =>
    resolveSettingsTab(requestedTab, mobileAccessEnabled, cloudAuthEnabled),
  );
  useEffect(() => {
    if (requestedTab === null) return;
    setTab(resolveSettingsTab(requestedTab, mobileAccessEnabled, cloudAuthEnabled));
    useAppUiStore.setState({ settingsModalTab: null });
  }, [requestedTab, mobileAccessEnabled, cloudAuthEnabled]);
  useEffect(() => {
    setTab((current) => resolveSettingsTab(current, mobileAccessEnabled, cloudAuthEnabled));
  }, [mobileAccessEnabled, cloudAuthEnabled]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1">
        <div className="flex w-full min-w-0 shrink-0 overflow-x-auto overflow-y-hidden">
          <TabsList>
            <TabsTrigger value="models">{t("settings.tabs.text")}</TabsTrigger>
            <TabsTrigger value="image">{t("settings.tabs.image")}</TabsTrigger>
            <TabsTrigger value="general">{t("settings.tabs.general")}</TabsTrigger>
            {mobileAccessEnabled && <TabsTrigger value="mobile">{t("settings.tabs.mobile")}</TabsTrigger>}
            {cloudAuthEnabled && <TabsTrigger value="account">{t("settings.tabs.account")}</TabsTrigger>}
            <TabsTrigger value="help">{t("settings.tabs.help")}</TabsTrigger>
            <TabsTrigger value="about">{t("settings.tabs.about")}</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="models" className="mt-3 flex min-h-0 flex-col">
          <ModelGroupTab
            group={form.text}
            kind="text"
            loading={form.loading}
            loadError={form.loadError}
            cloudAuthEnabled={cloudAuthEnabled}
            onOpenAccountTab={cloudAuthEnabled ? () => setTab("account") : undefined}
          />
        </TabsContent>

        <TabsContent value="image" className="mt-3 flex min-h-0 flex-col">
          <ModelGroupTab
            group={form.image}
            kind="image"
            loading={form.loading}
            loadError={form.loadError}
            cloudAuthEnabled={false}
          />
        </TabsContent>

        <TabsContent value="general" className="mt-3 min-h-0 overflow-y-auto">
          <Field>
            <SectionTitle as={FieldLabel}>{t("settings.language")}</SectionTitle>
            <NativeSelect className="w-full" value={locale} onChange={(e) => void changeLocale(bridge, normalizeLocale(e.target.value))}>
              {SUPPORTED_LOCALES.map((loc) => (
                <NativeSelectOption key={loc} value={loc}>{LOCALE_LABELS[loc]}</NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          {desktopPrefsEnabled && (
            <>
              <Field className="mt-5">
                <SectionTitle as={FieldLabel}>{t("settings.appearance")}</SectionTitle>
                <NativeSelect className="w-full" value={theme} onChange={(e) => void setTheme(bridge, e.target.value as ThemeMode)}>
                  <NativeSelectOption value="light">{t("settings.appearance.light")}</NativeSelectOption>
                  <NativeSelectOption value="dark">{t("settings.appearance.dark")}</NativeSelectOption>
                  <NativeSelectOption value="system">{t("settings.appearance.system")}</NativeSelectOption>
                </NativeSelect>
              </Field>
              <FieldGroup className="mt-5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <span className="text-sm font-medium leading-none">{t("settings.debugTools")}</span>
                    <span className="text-xs text-muted-foreground">{t("settings.debugToolsDesc")}</span>
                  </div>
                  <Switch
                    checked={debugToolsEnabled}
                    onCheckedChange={(checked) => { void setDebugToolsEnabled(bridge, checked); }}
                  />
                </div>
              </FieldGroup>
            </>
          )}
          <FieldGroup className="mt-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-sm font-medium leading-none">{t("settings.contentTabs")}</span>
                <span className="text-xs text-muted-foreground">{t("settings.contentTabsDesc")}</span>
              </div>
              <Switch
                checked={tabsEnabled}
                aria-label={t("settings.contentTabs")}
                onCheckedChange={(checked) => { void setTabsEnabled(bridge, checked); }}
              />
            </div>
          </FieldGroup>
          {desktopPrefsEnabled && (
            <FieldGroup className="mt-5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium leading-none">{t("settings.closeToTray")}</span>
                  <span className="text-xs text-muted-foreground">{t("settings.closeToTrayDesc")}</span>
                </div>
                <Switch
                  checked={closeToTray}
                  aria-label={t("settings.closeToTray")}
                  onCheckedChange={(checked) => { void setCloseToTray(bridge, checked); }}
                />
              </div>
            </FieldGroup>
          )}
        </TabsContent>

        {mobileAccessEnabled && (
          <TabsContent value="mobile" className="mt-3 min-h-0 overflow-y-auto">
            <MobileAccessPanel />
          </TabsContent>
        )}

        {cloudAuthEnabled && (
          <TabsContent value="account" className="mt-3 min-h-0 overflow-y-auto">
            <AccountPanel />
          </TabsContent>
        )}

        <TabsContent value="help" className="mt-3 min-h-0 overflow-y-auto">
          <HelpPanel />
        </TabsContent>

        <TabsContent value="about" className="mt-3 min-h-0 overflow-y-auto">
          <UpdateChecker />
        </TabsContent>
      </Tabs>
    </div>
  );
}

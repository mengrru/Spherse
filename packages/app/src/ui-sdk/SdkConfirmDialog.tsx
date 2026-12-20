import { useI18n } from "@spherse/i18n/react";
import type { TranslationKey } from "@spherse/i18n";
import type { SdkContainer } from "@spherse/sdk";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { useSdkConfirmStore } from "./confirm-store";

const CONTAINER_LABEL_KEYS: Record<SdkContainer, TranslationKey> = {
  home: "ui-sdk.container.home",
  "side-panel": "ui-sdk.container.sidePanel",
  "floating-panel": "ui-sdk.container.floatingPanel",
  "chat-card": "ui-sdk.container.chatCard",
  "content-preview": "ui-sdk.container.contentPreview",
  "floating-content": "ui-sdk.container.floatingContent",
  "split-pane": "ui-sdk.container.splitPane",
};

export function SdkConfirmDialog({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const pending = useSdkConfirmStore((s) => s.pending);
  const settle = useSdkConfirmStore((s) => s.settle);

  const open = pending !== null && pending.projectId === projectId;
  if (!open || !pending) return null;

  const sourceLabel = t(CONTAINER_LABEL_KEYS[pending.container]);

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) settle(false, { recordCooldown: true });
      }}
    >
      <AlertDialogContent className="z-[110]" overlayClassName="z-[110]">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {pending.title || t("ui-sdk.confirm.defaultTitle")}
          </AlertDialogTitle>
          <p className="text-xs text-muted-foreground">
            {t("ui-sdk.confirm.sourceHint", { source: sourceLabel })}
          </p>
          <AlertDialogDescription className="whitespace-pre-wrap break-words">
            {pending.message}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel
            onClick={() => settle(false, { recordCooldown: true })}
          >
            {pending.cancelText || t("common.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant={pending.destructive ? "destructive" : "default"}
            onClick={() => settle(true, { recordCooldown: false })}
          >
            {pending.confirmText || t("ui-sdk.confirm.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

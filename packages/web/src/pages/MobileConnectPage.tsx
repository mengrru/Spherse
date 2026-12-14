import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useI18n } from "@spherse/i18n/react";
import { toast } from "sonner";
import { CameraIcon, KeyboardIcon, Loader2Icon } from "lucide-react";
import { Button } from "@spherse/app/ui/button";
import { WebDisconnectButton } from "@spherse/app/web-disconnect";
import type { ConnectPayload } from "@spherse/app/connect-payload";
import { useHostBridge } from "@spherse/app/host-bridge-context";
import { useAppStore } from "@spherse/app/stores/app";
import { useBusStore } from "@spherse/app/stores/bus";
import { runWebVersionGuard } from "../version-guard";
import {
  createCandidateWebHostBridge,
  persistWebConnection,
  readWebConnection,
} from "../host-bridge-web";
import { ManualPanel } from "./connect/ManualPanel";
import { ConfirmDeepLinkPanel } from "./connect/ConfirmDeepLinkPanel";
import {
  baseUrlErrorTranslationKey,
  sanitizeTargetPath,
  validateConnectBaseUrl,
} from "./connect/connect-validation";

const ScanPanel = lazy(() =>
  import("./connect/ScanPanel").then((m) => ({ default: m.ScanPanel })),
);

type Mode = "menu" | "scan" | "manual";

interface PendingDeepLink {
  baseUrl: string;
  token: string;
  targetPath?: string;
}

export function MobileConnectPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const bridge = useHostBridge();
  const restoreProjects = useAppStore((state) => state.restoreProjects);
  const [searchParams, setSearchParams] = useSearchParams();
  const [mode, setMode] = useState<Mode>("menu");
  const [submitting, setSubmitting] = useState(false);
  const [manualBaseUrl, setManualBaseUrl] = useState("");
  const [manualToken, setManualToken] = useState("");
  const [pendingDeepLink, setPendingDeepLink] = useState<PendingDeepLink | null>(null);
  const [savedBaseUrl, setSavedBaseUrl] = useState<string | null>(
    () => readWebConnection()?.baseUrl ?? null,
  );
  const connectingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleConnect = async (conn: ConnectPayload, targetPath?: string) => {
    if (connectingRef.current) return;
    const urlValidation = validateConnectBaseUrl(conn.baseUrl);
    if (!urlValidation.ok) {
      toast.error(t(baseUrlErrorTranslationKey(urlValidation.reason)));
      return;
    }
    const trimmedToken = conn.token.trim();
    if (trimmedToken === "") {
      toast.error(t("mobile-connect.invalidQr"));
      return;
    }

    const normalizedConn = { baseUrl: urlValidation.normalizedUrl, token: trimmedToken };
    const safeTargetPath = sanitizeTargetPath(targetPath ?? conn.targetPath);
    const candidateBridge = createCandidateWebHostBridge(bridge, normalizedConn);

    connectingRef.current = true;
    setSubmitting(true);
    try {
      const firstProjectId = await restoreProjects(candidateBridge, { initialGate: false });
      persistWebConnection(normalizedConn);
      if (mountedRef.current) {
        setSavedBaseUrl(normalizedConn.baseUrl);
      }
      void useBusStore.getState().init(bridge);
      const finish = () => {
        if (!mountedRef.current) return;
        toast.success(t("mobile-connect.connected"));
        if (safeTargetPath) {
          navigate(safeTargetPath, { replace: true });
        } else if (firstProjectId) {
          navigate(`/project/${firstProjectId}`, { replace: true });
        } else {
          navigate("/", { replace: true });
        }
      };
      const compatibility = await runWebVersionGuard(finish, normalizedConn);
      if (!mountedRef.current) return;
      if (compatibility === "incompatible") return;
      finish();
    } catch (err) {
      if (mountedRef.current) {
        toast.error(t("mobile-connect.connectFailed", { error: (err as Error).message }));
      }
    } finally {
      connectingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  useEffect(() => {
    const hasBase = searchParams.has("base");
    const hasToken = searchParams.has("token");
    if (!hasBase && !hasToken) return;

    const base = searchParams.get("base");
    const token = searchParams.get("token")?.trim() ?? "";
    const path = searchParams.get("targetPath");
    const cleaned = new URLSearchParams(searchParams);
    cleaned.delete("base");
    cleaned.delete("token");
    cleaned.delete("targetPath");
    setSearchParams(cleaned, { replace: true });

    if (!base || !token) return;
    const validation = validateConnectBaseUrl(base);
    if (!validation.ok) {
      toast.error(t(baseUrlErrorTranslationKey(validation.reason)));
      return;
    }
    setMode("menu");
    setPendingDeepLink({
      baseUrl: validation.normalizedUrl,
      token,
      targetPath: sanitizeTargetPath(path),
    });
  }, [searchParams, setSearchParams, t]);

  const handleConfirmDeepLink = () => {
    if (!pendingDeepLink) return;
    const target = pendingDeepLink;
    setPendingDeepLink(null);
    void handleConnect({ baseUrl: target.baseUrl, token: target.token }, target.targetPath);
  };

  const handleCancelDeepLink = () => {
    setPendingDeepLink(null);
    setMode("menu");
    const activeProjectId = useAppStore.getState().activeProjectId;
    if (activeProjectId) {
      navigate(`/project/${activeProjectId}`, { replace: true });
    }
  };

  return (
    <div className="flex h-full flex-1 flex-col items-center justify-center overflow-auto bg-background px-6 text-foreground">
      <header className="mb-8 text-center">
        <h1 className="mb-2 text-3xl font-semibold">{t("mobile-connect.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("mobile-connect.subtitle")}</p>
      </header>

      {submitting ? (
        <div className="flex w-full max-w-sm flex-col items-center gap-3 py-8 text-muted-foreground">
          <Loader2Icon className="size-6 animate-spin" />
          <p className="text-sm">{t("mobile-connect.connecting")}</p>
        </div>
      ) : pendingDeepLink ? (
        <ConfirmDeepLinkPanel
          baseUrl={pendingDeepLink.baseUrl}
          currentBaseUrl={savedBaseUrl}
          submitting={submitting}
          onConfirm={handleConfirmDeepLink}
          onCancel={handleCancelDeepLink}
        />
      ) : mode === "menu" ? (
        <div className="flex w-full max-w-sm flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <Button variant="outline" className="h-24 flex-col gap-2" onClick={() => setMode("scan")}>
              <CameraIcon className="size-7" />
              {t("mobile-connect.scan")}
            </Button>
            <Button variant="outline" className="h-24 flex-col gap-2" onClick={() => setMode("manual")}>
              <KeyboardIcon className="size-7" />
              {t("mobile-connect.manual")}
            </Button>
          </div>
          {savedBaseUrl && <WebDisconnectButton variant="panel" className="mt-4" />}
        </div>
      ) : mode === "scan" ? (
        <Suspense fallback={null}>
          <ScanPanel
            onDetected={(conn) => handleConnect(conn, conn.targetPath)}
            onSwitchToManual={() => setMode("manual")}
            onBack={() => setMode("menu")}
          />
        </Suspense>
      ) : (
        <ManualPanel
          baseUrl={manualBaseUrl}
          token={manualToken}
          submitting={submitting}
          onBaseUrlChange={setManualBaseUrl}
          onTokenChange={setManualToken}
          onBack={() => setMode("menu")}
          onSubmit={handleConnect}
        />
      )}
    </div>
  );
}

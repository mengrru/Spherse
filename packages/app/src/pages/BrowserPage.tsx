import { useNavigate, useSearchParams } from "react-router";
import { useProjectCtx } from "../context/project-context";
import { useProjectNavigation } from "../lib/use-project-navigation";
import { useFeature } from "../lib/use-feature";
import { BrowserPageView } from "../features/browser/BrowserPageView";
import { isLoopbackUrl, useExcludedBrowserOrigins } from "../features/browser/open-external-url";
import { useCloseActiveTab } from "../features/tabs";

export function BrowserPage() {
  const { projectId } = useProjectCtx();
  const browserEnabled = useFeature("browser");
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { back } = useProjectNavigation();
  const closeActiveTab = useCloseActiveTab();
  const excludedOrigins = useExcludedBrowserOrigins();

  const url = searchParams.get("url");

  if (!browserEnabled || !url || !isLoopbackUrl(url, excludedOrigins)) {
    navigate(`/project/${projectId}`, { replace: true });
    return null;
  }

  return (
    <BrowserPageView
      projectId={projectId}
      url={url}
      onBack={back}
      onDetach={() => closeActiveTab(back)}
    />
  );
}

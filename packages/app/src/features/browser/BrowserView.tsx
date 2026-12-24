import { useFadeReveal } from "../../hooks/use-fade-reveal";
import { cn } from "../../lib/utils";
import { isLoopbackUrl, useExcludedBrowserOrigins } from "./open-external-url";

interface BrowserViewProps {
  url: string;
  refreshKey: number;
}

export function BrowserView({ url, refreshKey }: BrowserViewProps) {
  const excludedOrigins = useExcludedBrowserOrigins();
  const reveal = useFadeReveal(`${url}:${refreshKey}`);
  if (!isLoopbackUrl(url, excludedOrigins)) return null;

  return (
    <iframe
      key={refreshKey}
      src={url}
      title="Browser"
      className={cn("h-full w-full border-0 bg-background", reveal.className)}
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
      onLoad={reveal.onLoad}
      onError={reveal.onError}
      onAnimationStart={reveal.onAnimationStart}
      onAnimationEnd={reveal.onAnimationEnd}
    />
  );
}

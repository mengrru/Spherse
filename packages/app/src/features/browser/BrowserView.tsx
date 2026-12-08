import { isLoopbackUrl, useExcludedBrowserOrigins } from "./open-external-url";

interface BrowserViewProps {
  url: string;
  refreshKey: number;
}

export function BrowserView({ url, refreshKey }: BrowserViewProps) {
  const excludedOrigins = useExcludedBrowserOrigins();
  if (!isLoopbackUrl(url, excludedOrigins)) return null;

  return (
    <iframe
      key={refreshKey}
      src={url}
      title="Browser"
      className="h-full w-full border-0 bg-background"
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
    />
  );
}

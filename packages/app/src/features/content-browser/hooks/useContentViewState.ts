import { useCallback, useState } from "react";
import { classifyFileKind } from "../file-kind";
import { useContentRefreshKey } from "./useContentRefreshKey";

interface ContentViewStateOptions {
  filePath: string;
  binary: boolean;
  loading: boolean;
  error: string | null;
  dataUpdatedAt: number;
  reload: () => void;
}

export function useContentViewState({ filePath, binary, loading, error, dataUpdatedAt, reload }: ContentViewStateOptions) {
  const [htmlView, setHtmlView] = useState<"preview" | "source">("preview");
  const { refreshKey, bump } = useContentRefreshKey(filePath, dataUpdatedAt);
  const [findOpen, setFindOpen] = useState(false);

  const refresh = useCallback(() => {
    reload();
    bump();
  }, [reload, bump]);

  const kind = classifyFileKind(filePath);
  const findable = !error && !binary && !kind.isImage && !(kind.isHtml && htmlView === "preview");

  return {
    ...kind,
    htmlView,
    setHtmlView,
    refreshKey,
    refresh,
    findOpen,
    setFindOpen,
    toggleFind: useCallback(() => setFindOpen((v) => !v), []),
    findable,
    findDisabled: loading,
  };
}

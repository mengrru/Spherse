import { useCallback, useState } from "react";

export function useContentRefreshKey(filePath: string, dataUpdatedAt: number) {
  const [refreshKey, setRefreshKey] = useState(0);
  const [prevData, setPrevData] = useState({ filePath, dataUpdatedAt });

  if (prevData.filePath !== filePath) {
    setPrevData({ filePath, dataUpdatedAt });
  } else if (prevData.dataUpdatedAt !== dataUpdatedAt) {
    setPrevData({ filePath, dataUpdatedAt });
    if (prevData.dataUpdatedAt > 0 && dataUpdatedAt > 0) {
      setRefreshKey((k) => k + 1);
    }
  }

  const bump = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  return { refreshKey, bump };
}

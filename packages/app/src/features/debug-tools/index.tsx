import { useEffect, useState } from "react";
import { DebugMenu } from "./DebugMenu";
import { useSettingsStore } from "../../stores/settings-store";
import { useHostBridge } from "../../context/host-bridge-context";
import { useFeature } from "../../lib/use-feature";

export function DebugTools() {
  const bridge = useHostBridge();
  const debugToolsFeature = useFeature("debug-tools");
  const [isDev, setIsDev] = useState(false);
  const debugToolsEnabled = useSettingsStore((s) => s.debugToolsEnabled);

  useEffect(() => {
    if (!debugToolsFeature || !bridge.devTools) return;
    void bridge.devTools.isDev().then(setIsDev);
  }, [bridge, debugToolsFeature]);

  if (!debugToolsFeature || !bridge.devTools || (!isDev && !debugToolsEnabled)) return null;

  return <DebugMenu />;
}

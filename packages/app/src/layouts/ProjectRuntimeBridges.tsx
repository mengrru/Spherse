import { FloatingChatManager } from "../features/floating-chat";
import { FloatingContentBrowserManager } from "../features/floating-content-browser";
import { FloatingPanelsManager, FloatingPanelsQueryBridge } from "../features/floating-panels";
import { BrowserManager } from "../features/browser";
import { TriggerEventBridge } from "../features/agent-trigger/TriggerEventBridge";
import { FeatureGate } from "../components/FeatureGate";
import { UiSdkBridge } from "../ui-sdk";
import { ContentQueryBridge } from "../features/content-browser/ContentQueryBridge";
import { ThemeQueryBridge } from "../features/project-settings/theme-settings/ThemeQueryBridge";
import { WelcomePageQueryBridge } from "../features/welcome-page/WelcomePageQueryBridge";
import { CustomSidePanelQueryBridge } from "../features/custom-side-panel/CustomSidePanelQueryBridge";
import { TabRouteBridge } from "../features/tabs";
import { SplitRouteBridge } from "../features/split-pane";
import { PreviewTicketBridge } from "./PreviewTicketBridge";

export function ProjectRuntimeBridges() {
  return (
    <>
      <FeatureGate feature="floating-chat">
        <FloatingChatManager />
      </FeatureGate>
      <FeatureGate feature="floating-content-browser">
        <FloatingContentBrowserManager />
      </FeatureGate>
      <FeatureGate feature="floating-browser">
        <BrowserManager />
      </FeatureGate>
      <FloatingPanelsManager />
      <UiSdkBridge />
      <PreviewTicketBridge />
      <FeatureGate feature="agent-trigger">
        <TriggerEventBridge />
      </FeatureGate>
      <ContentQueryBridge />
      <ThemeQueryBridge />
      <WelcomePageQueryBridge />
      <CustomSidePanelQueryBridge />
      <FloatingPanelsQueryBridge />
      <TabRouteBridge />
      <FeatureGate feature="content-split-pane">
        <SplitRouteBridge />
      </FeatureGate>
    </>
  );
}

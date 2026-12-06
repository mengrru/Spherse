import { useHostBridge } from "../context/host-bridge-context";
import { FeatureGate } from "../components/FeatureGate";
import { useFeature } from "../lib/use-feature";
import { OnboardingPage as OnboardingPageFeature } from "../features/onboarding/OnboardingPage";

export function OnboardingPage() {
  const bridge = useHostBridge();
  const remoteConnection = useFeature("remote-connection");
  if (remoteConnection && bridge.renderConnectPage) {
    return <>{bridge.renderConnectPage()}</>;
  }
  return (
    <FeatureGate feature="open-project">
      <OnboardingPageFeature />
    </FeatureGate>
  );
}

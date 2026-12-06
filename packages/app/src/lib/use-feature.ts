import { useSyncExternalStore } from "react";
import { useHostBridge } from "../context/host-bridge-context";
import { getPointer, subscribePointer, type Pointer } from "../hooks/use-pointer";
import { getViewport, subscribeViewport, type Viewport } from "../hooks/use-viewport";
import { FEATURE_RULES, isFeatureEnabled, type FeatureName } from "./feature-registry";

const NOOP_SUBSCRIBE = () => () => {};
const DEFAULT_VIEWPORT = (): Viewport => "wide";
const DEFAULT_POINTER = (): Pointer => "fine";

export function useFeature(feature: FeatureName): boolean {
  const { surface, channel } = useHostBridge();
  const rule = FEATURE_RULES[feature];
  const viewport = useSyncExternalStore(
    rule.viewport !== undefined ? subscribeViewport : NOOP_SUBSCRIBE,
    rule.viewport !== undefined ? getViewport : DEFAULT_VIEWPORT,
    DEFAULT_VIEWPORT,
  );
  const pointer = useSyncExternalStore(
    rule.pointer !== undefined ? subscribePointer : NOOP_SUBSCRIBE,
    rule.pointer !== undefined ? getPointer : DEFAULT_POINTER,
    DEFAULT_POINTER,
  );
  return isFeatureEnabled(feature, { surface, viewport, pointer, channel });
}

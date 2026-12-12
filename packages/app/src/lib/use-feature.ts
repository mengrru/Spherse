import { useSyncExternalStore } from "react";
import { useHostBridge } from "../context/host-bridge-context";
import { useProjectCtxOrNull } from "../context/project-context";
import { getPointer, subscribePointer, type Pointer } from "../hooks/use-pointer";
import { getViewport, subscribeViewport, type Viewport } from "../hooks/use-viewport";
import { useHasRuntimeCapabilities } from "../queries/capabilities";
import { FEATURE_RULES, isStaticFeatureEnabled, type FeatureName } from "./feature-registry";

const NOOP_SUBSCRIBE = () => () => {};
const DEFAULT_VIEWPORT = (): Viewport => "wide";
const DEFAULT_POINTER = (): Pointer => "fine";

export function useFeature(feature: FeatureName): boolean {
  const { surface, channel } = useHostBridge();
  const projectCtx = useProjectCtxOrNull();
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
  const runtimeAllowed = useHasRuntimeCapabilities(
    rule.requiresRuntime,
    projectCtx?.projectId ?? null,
  );
  return runtimeAllowed && isStaticFeatureEnabled(feature, { surface, viewport, pointer, channel });
}

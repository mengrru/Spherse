import { useCallback, useEffect, useRef, useState, type FocusEvent, type PointerEvent, type RefObject } from "react";

const HOVER_SHOW_DELAY_MS = 250;
const HOVER_HIDE_DELAY_MS = 200;

function isKeyboardFocusTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  try {
    return target.matches(":focus-visible");
  } catch {
    return false;
  }
}

interface UsePanelChromeOptions {
  isCoarse: boolean;
  isActiveTouchPanel: boolean;
  onActivateTouchPanel: () => void;
  onDeactivateTouchPanel: () => void;
  onFocusPanel: () => void;
  interacting: boolean;
  contextMenuOpen: boolean;
  forceChrome: boolean;
  panelRootRef: RefObject<HTMLDivElement | null>;
}

export function usePanelChrome({
  isCoarse,
  isActiveTouchPanel,
  onActivateTouchPanel,
  onDeactivateTouchPanel,
  onFocusPanel,
  interacting,
  contextMenuOpen,
  forceChrome,
  panelRootRef,
}: UsePanelChromeOptions) {
  const [hovered, setHovered] = useState(false);
  const [focusedWithin, setFocusedWithin] = useState(false);
  const pointerInsideRef = useRef(false);
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFocusPanelRef = useRef(onFocusPanel);
  const onDeactivateTouchPanelRef = useRef(onDeactivateTouchPanel);
  const onActivateTouchPanelRef = useRef(onActivateTouchPanel);

  useEffect(() => {
    onFocusPanelRef.current = onFocusPanel;
    onDeactivateTouchPanelRef.current = onDeactivateTouchPanel;
    onActivateTouchPanelRef.current = onActivateTouchPanel;
  }, [onFocusPanel, onDeactivateTouchPanel, onActivateTouchPanel]);

  const clearTimers = useCallback(() => {
    if (showTimerRef.current) {
      clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => {
    if (isCoarse || interacting || contextMenuOpen || pointerInsideRef.current) return;
    if (!hovered) return;
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      if (!pointerInsideRef.current) setHovered(false);
    }, HOVER_HIDE_DELAY_MS);
  }, [isCoarse, interacting, contextMenuOpen, hovered]);

  const handlePointerEnter = useCallback(
    (e: PointerEvent) => {
      pointerInsideRef.current = true;
      if (isCoarse) return;
      if (hideTimerRef.current) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
      if (e.pointerType === "touch") {
        if (showTimerRef.current) {
          clearTimeout(showTimerRef.current);
          showTimerRef.current = null;
        }
        setHovered(true);
        return;
      }
      if (hovered || showTimerRef.current) return;
      showTimerRef.current = setTimeout(() => {
        showTimerRef.current = null;
        if (pointerInsideRef.current) setHovered(true);
      }, HOVER_SHOW_DELAY_MS);
    },
    [isCoarse, hovered],
  );

  const handlePointerLeave = useCallback(() => {
    pointerInsideRef.current = false;
    if (isCoarse) return;
    if (showTimerRef.current) {
      clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (interacting || contextMenuOpen) return;
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      if (!pointerInsideRef.current) setHovered(false);
    }, HOVER_HIDE_DELAY_MS);
  }, [isCoarse, interacting, contextMenuOpen]);

  const handleFocus = useCallback(
    (e: FocusEvent<HTMLDivElement>) => {
      if (!isCoarse && isKeyboardFocusTarget(e.target)) {
        setFocusedWithin(true);
      }
    },
    [isCoarse],
  );

  const handleBlur = useCallback(
    (e: FocusEvent<HTMLDivElement>) => {
      const next = e.relatedTarget as Node | null;
      if (next && panelRootRef.current?.contains(next)) return;
      setFocusedWithin(false);
    },
    [panelRootRef],
  );

  useEffect(() => {
    if (!isCoarse || !isActiveTouchPanel || interacting || contextMenuOpen) return;

    const handleOutsidePointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node | null;
      if (target && panelRootRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-slot="context-menu-content"]')) return;
      onDeactivateTouchPanelRef.current();
    };

    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    };
  }, [isCoarse, isActiveTouchPanel, interacting, contextMenuOpen, panelRootRef]);

  useEffect(() => {
    const handleWindowBlur = () => {
      const active = document.activeElement;
      const focusedInsideSelf = Boolean(active && panelRootRef.current?.contains(active));
      if (focusedInsideSelf) {
        onFocusPanelRef.current();
        return;
      }
      if (isCoarse && isActiveTouchPanel && !interacting && !contextMenuOpen) {
        onDeactivateTouchPanelRef.current();
      }
    };

    window.addEventListener("blur", handleWindowBlur);
    return () => window.removeEventListener("blur", handleWindowBlur);
  }, [isCoarse, isActiveTouchPanel, interacting, contextMenuOpen, panelRootRef]);

  const chromeVisible =
    forceChrome ||
    interacting ||
    contextMenuOpen ||
    (isCoarse ? isActiveTouchPanel : hovered || focusedWithin);

  const showTapShield = isCoarse && !chromeVisible;

  const handleTapShieldClick = useCallback(() => {
    onFocusPanelRef.current();
    onActivateTouchPanelRef.current();
  }, []);

  return {
    chromeVisible,
    showTapShield,
    handlePointerEnter,
    handlePointerLeave,
    handleFocus,
    handleBlur,
    handleTapShieldClick,
  };
}

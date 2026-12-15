import { useCallback, useState } from "react";

type FadeRevealPhase = "pending" | "loaded" | "revealing" | "revealed";

const PENDING_CLASSES: readonly [string, string] = [
  "opacity-0 animate-[sp-fade-in-a_150ms_ease-out_450ms_forwards] motion-reduce:opacity-100 motion-reduce:animate-none",
  "opacity-0 animate-[sp-fade-in-b_150ms_ease-out_450ms_forwards] motion-reduce:opacity-100 motion-reduce:animate-none",
];
const LOADED_CLASS =
  "opacity-100 transition-opacity duration-150 ease-out motion-reduce:transition-none";
const REVEALED_CLASS = "opacity-100";

export function useFadeReveal(revealKey: string) {
  const [state, setState] = useState<{
    key: string;
    phase: FadeRevealPhase;
    cycle: 0 | 1;
  }>({
    key: revealKey,
    phase: "pending",
    cycle: 0,
  });

  let activePhase = state.phase;
  let activeCycle = state.cycle;

  if (state.key !== revealKey) {
    activePhase = "pending";
    activeCycle = state.cycle === 0 ? 1 : 0;
    setState({ key: revealKey, phase: "pending", cycle: activeCycle });
  }

  const onLoad = useCallback(() => {
    setState((prev) =>
      prev.phase === "pending" ? { ...prev, phase: "loaded" } : prev,
    );
  }, []);

  const onError = useCallback(() => {
    setState((prev) =>
      prev.phase === "revealed" ? prev : { ...prev, phase: "revealed" },
    );
  }, []);

  const onAnimationStart = useCallback(() => {
    setState((prev) =>
      prev.phase === "pending" ? { ...prev, phase: "revealing" } : prev,
    );
  }, []);

  const onAnimationEnd = useCallback(() => {
    setState((prev) =>
      prev.phase === "revealing" || prev.phase === "pending"
        ? { ...prev, phase: "revealed" }
        : prev,
    );
  }, []);

  const className =
    activePhase === "loaded"
      ? LOADED_CLASS
      : activePhase === "revealed"
        ? REVEALED_CLASS
        : PENDING_CLASSES[activeCycle];

  return {
    phase: activePhase,
    className,
    onLoad,
    onError,
    onAnimationStart,
    onAnimationEnd,
  };
}

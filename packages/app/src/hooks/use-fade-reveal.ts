import { useCallback, useState } from "react";

type FadeRevealPhase = "pending" | "loaded" | "revealing" | "revealed";

const PENDING_CLASS =
  "opacity-0 animate-[sp-fade-in_150ms_ease-out_450ms_forwards] motion-reduce:opacity-100 motion-reduce:animate-none";
const LOADED_CLASS =
  "opacity-100 transition-opacity duration-150 ease-out motion-reduce:transition-none";
const REVEALED_CLASS = "opacity-100";

export function useFadeReveal(revealKey: string) {
  const [state, setState] = useState<{ key: string; phase: FadeRevealPhase }>({
    key: revealKey,
    phase: "pending",
  });

  if (state.key !== revealKey) {
    setState({ key: revealKey, phase: "pending" });
  }

  const phase = state.key === revealKey ? state.phase : "pending";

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
    phase === "loaded"
      ? LOADED_CLASS
      : phase === "revealed"
        ? REVEALED_CLASS
        : PENDING_CLASS;

  return {
    phase,
    className,
    onLoad,
    onError,
    onAnimationStart,
    onAnimationEnd,
  };
}

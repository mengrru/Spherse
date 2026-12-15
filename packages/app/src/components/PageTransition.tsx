import { useState, type ReactNode } from "react";
import { cn } from "../lib/utils";

export type PageTransitionDuration = "page" | "view";

export interface PageTransitionProps {
  transitionKey: string;
  duration?: PageTransitionDuration;
  animateOnMount?: boolean;
  className?: string;
  children: ReactNode;
}

const TRANSITION_CLASSES: Record<PageTransitionDuration, readonly [string, string]> = {
  page: [
    "animate-[sp-fade-in-a_160ms_ease-out_both] motion-reduce:animate-none",
    "animate-[sp-fade-in-b_160ms_ease-out_both] motion-reduce:animate-none",
  ],
  view: [
    "animate-[sp-fade-in-a_130ms_ease-out_both] motion-reduce:animate-none",
    "animate-[sp-fade-in-b_130ms_ease-out_both] motion-reduce:animate-none",
  ],
};

export function PageTransition({
  transitionKey,
  duration = "view",
  animateOnMount = true,
  className,
  children,
}: PageTransitionProps) {
  const [state, setState] = useState<{
    key: string;
    phase: 0 | 1;
    animated: boolean;
  }>({
    key: transitionKey,
    phase: 0,
    animated: animateOnMount,
  });

  let activePhase = state.phase;
  let activeAnimated = state.animated;

  if (state.key !== transitionKey) {
    activePhase = state.phase === 0 ? 1 : 0;
    activeAnimated = true;
    setState({ key: transitionKey, phase: activePhase, animated: true });
  }

  return (
    <div className={cn(className, activeAnimated && TRANSITION_CLASSES[duration][activePhase])}>
      {children}
    </div>
  );
}

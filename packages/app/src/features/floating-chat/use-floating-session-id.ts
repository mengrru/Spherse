import { useFeature } from "../../lib/use-feature";
import { useFloatingChatStore } from "./store";

export function useFloatingSessionId(projectId: string): string | null {
  const enabled = useFeature("floating-chat");
  const sessionId = useFloatingChatStore((s) => s.byProject[projectId]?.sessionId ?? null);
  return enabled ? sessionId : null;
}

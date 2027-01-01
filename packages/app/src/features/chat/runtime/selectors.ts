import { useChatSessionStore } from "./session-store";

export function useSessionStreaming(sessionId: string): boolean {
  return useChatSessionStore(
    (state) => state.sessions[sessionId]?.streaming ?? false,
  );
}

export function useProjectHasStreamingSession(projectId: string | null): boolean {
  return useChatSessionStore((state) => {
    if (!projectId) return false;
    for (const session of Object.values(state.sessions)) {
      if (session.projectId === projectId && session.streaming) {
        return true;
      }
    }
    return false;
  });
}

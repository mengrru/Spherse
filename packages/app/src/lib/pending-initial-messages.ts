const pendingByProject = new Map<string, Map<string, string>>();

export function setPendingInitialMessage(
  projectId: string,
  sessionId: string,
  message: string,
): void {
  let projectMap = pendingByProject.get(projectId);
  if (!projectMap) {
    projectMap = new Map();
    pendingByProject.set(projectId, projectMap);
  }
  projectMap.set(sessionId, message);
}

export function hasPendingInitialMessage(projectId: string, sessionId: string): boolean {
  return pendingByProject.get(projectId)?.has(sessionId) ?? false;
}

export function consumePendingInitialMessage(
  projectId: string,
  sessionId: string,
): string | undefined {
  const projectMap = pendingByProject.get(projectId);
  const message = projectMap?.get(sessionId);
  if (message === undefined) return undefined;
  projectMap!.delete(sessionId);
  if (projectMap!.size === 0) {
    pendingByProject.delete(projectId);
  }
  return message;
}

export function clearPendingInitialMessage(projectId: string, sessionId: string): void {
  const projectMap = pendingByProject.get(projectId);
  if (!projectMap) return;
  projectMap.delete(sessionId);
  if (projectMap.size === 0) {
    pendingByProject.delete(projectId);
  }
}

export function clearProjectPendingInitialMessages(projectId: string): void {
  pendingByProject.delete(projectId);
}

export function clearAllPendingInitialMessages(): void {
  pendingByProject.clear();
}

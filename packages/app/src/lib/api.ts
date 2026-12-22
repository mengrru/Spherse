export function createAuthedFetch(accessToken?: string | null) {
  const authHeaders: Record<string, string> | undefined = accessToken
    ? { Authorization: `Bearer ${accessToken}` }
    : undefined;
  return function authedFetch(url: string, init: RequestInit = {}): Promise<Response> {
    if (!authHeaders) return fetch(url, init);
    const userHeaders = init.headers as Record<string, string> | undefined;
    return fetch(url, {
      ...init,
      headers: userHeaders ? { ...authHeaders, ...userHeaders } : authHeaders,
    });
  };
}

export function buildWsUrl(baseUrl: string, path: string, accessToken?: string | null): string {
  const wsBase = baseUrl.replace(/^http/, "ws");
  const url = `${wsBase}${path}`;
  if (!accessToken) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}token=${encodeURIComponent(accessToken)}`;
}

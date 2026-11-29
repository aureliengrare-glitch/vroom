import type { UpstreamEndpoint, UpstreamQuery, UpstreamResponseMap } from '../shared/upstream-types.ts';

export class UnauthenticatedError extends Error {
  override name = 'UnauthenticatedError';
}

export class ApiError extends Error {
  override name = 'ApiError';
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Listeners notified on any 401, so the app can drop to the login screen. */
const unauthListeners = new Set<() => void>();
export function onUnauthenticated(listener: () => void): () => void {
  unauthListeners.add(listener);
  return () => unauthListeners.delete(listener);
}

/** Typed GET to the session-protected proxy: /api/<endpoint>?<query>. */
export async function apiGet<E extends UpstreamEndpoint>(
  endpoint: E,
  query: UpstreamQuery = {},
  signal?: AbortSignal,
): Promise<UpstreamResponseMap[E]> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
  const qs = params.size > 0 ? `?${params}` : '';
  const res = await fetch(`/api/${endpoint}${qs}`, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    ...(signal ? { signal } : {}),
  });
  if (res.status === 401) {
    for (const l of unauthListeners) l();
    throw new UnauthenticatedError();
  }
  if (!res.ok) throw new ApiError(res.status, `GET /api/${endpoint} -> ${res.status}`);
  return (await res.json()) as UpstreamResponseMap[E];
}

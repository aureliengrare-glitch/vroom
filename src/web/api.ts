import {
  type ChargeCostRequest,
  SETTINGS_ROUTES,
  type SettingsPatch,
  type SettingsResponse,
} from '../shared/settings.ts';
import type { UpstreamEndpoint, UpstreamQuery, UpstreamResponseMap } from '../shared/upstream-types.ts';

export class UnauthenticatedError extends Error {
  override name = 'UnauthenticatedError';
}

export class ApiError extends Error {
  override name = 'ApiError';
  readonly status: number;
  readonly reason?: string;
  constructor(status: number, message: string, reason?: string) {
    super(message);
    this.status = status;
    if (reason !== undefined) this.reason = reason;
  }
}

/** Listeners notified on any 401, so the app can drop to the login screen. */
const unauthListeners = new Set<() => void>();
export function onUnauthenticated(listener: () => void): () => void {
  unauthListeners.add(listener);
  return () => unauthListeners.delete(listener);
}

function handleUnauthorized(): never {
  for (const l of unauthListeners) l();
  throw new UnauthenticatedError();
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
  if (res.status === 401) handleUnauthorized();
  if (!res.ok) throw new ApiError(res.status, `GET /api/${endpoint} -> ${res.status}`);
  return (await res.json()) as UpstreamResponseMap[E];
}

/** Read owner settings and per-session manual charge cost overrides. */
export async function apiGetSettings(signal?: AbortSignal): Promise<SettingsResponse> {
  const res = await fetch(SETTINGS_ROUTES.get, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    ...(signal ? { signal } : {}),
  });
  if (res.status === 401) handleUnauthorized();
  if (!res.ok) throw new ApiError(res.status, `GET ${SETTINGS_ROUTES.get} -> ${res.status}`);
  return (await res.json()) as SettingsResponse;
}

/** Persist a partial settings patch (CSRF-protected JSON POST). */
export async function apiSaveSettings(patch: SettingsPatch): Promise<SettingsResponse> {
  const res = await fetch(SETTINGS_ROUTES.save, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(patch),
  });
  if (res.status === 401) handleUnauthorized();
  if (!res.ok) {
    let reason: string | undefined;
    try {
      const body = (await res.json()) as { reason?: string; error?: string };
      reason = body.reason ?? body.error;
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiError(res.status, `POST ${SETTINGS_ROUTES.save} -> ${res.status}`, reason);
  }
  return (await res.json()) as SettingsResponse;
}

/** Upsert or delete (cost: null) a per-session manual charging cost override. */
export async function apiSaveChargeCost(req: ChargeCostRequest): Promise<SettingsResponse> {
  const res = await fetch(SETTINGS_ROUTES.chargeCost, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(req),
  });
  if (res.status === 401) handleUnauthorized();
  if (!res.ok) {
    let reason: string | undefined;
    try {
      const body = (await res.json()) as { reason?: string; error?: string };
      reason = body.reason ?? body.error;
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiError(res.status, `POST ${SETTINGS_ROUTES.chargeCost} -> ${res.status}`, reason);
  }
  return (await res.json()) as SettingsResponse;
}

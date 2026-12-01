import {
  type CreatePlaceRequest,
  DEFAULT_PLACE_RADIUS_M,
  type DeletePlaceRequest,
  type DismissSuggestionRequest,
  isPlaceIcon,
  PLACE_NAME_MAX,
  PLACE_NAME_MIN,
  PLACE_RADIUS_MAX_M,
  PLACE_RADIUS_MIN_M,
  SUGGESTION_KEY_PATTERN,
  type UpdatePlaceRequest,
} from '../../shared/places.ts';

export type PlaceIdValidation = { ok: true; id: number } | { ok: false; reason: string };
export type CreatePlaceValidation = { ok: true; value: CreatePlaceRequest } | { ok: false; reason: string };
export type UpdatePlaceValidation = { ok: true; value: UpdatePlaceRequest } | { ok: false; reason: string };
export type DeletePlaceValidation = { ok: true; value: DeletePlaceRequest } | { ok: false; reason: string };
export type DismissSuggestionValidation = { ok: true; value: DismissSuggestionRequest } | { ok: false; reason: string };

const POSITIVE_INT_RE = /^[1-9]\d*$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional check rejecting ASCII/C1 control chars in place names
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
const ALLOWED_FIELDS = new Set<string>(['name', 'icon', 'lat', 'lon', 'radiusM']);

function isRecord(body: unknown): body is Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body);
}

function validateName(
  raw: unknown,
  allowNull: boolean,
): { ok: true; value: string | null } | { ok: false; reason: string } {
  if (raw === null) {
    if (allowNull) return { ok: true, value: null };
    return { ok: false, reason: `name must be ${PLACE_NAME_MIN}..${PLACE_NAME_MAX} characters` };
  }
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'name must be a string' };
  }
  const trimmed = raw.trim();
  if (trimmed.length < PLACE_NAME_MIN || trimmed.length > PLACE_NAME_MAX) {
    return { ok: false, reason: `name must be ${PLACE_NAME_MIN}..${PLACE_NAME_MAX} characters` };
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, reason: 'name must not contain control characters' };
  }
  return { ok: true, value: trimmed };
}

function validateCoord(
  raw: unknown,
  min: number,
  max: number,
): { ok: true; value: number } | { ok: false; reason: string } {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max) {
    return { ok: false, reason: 'coordinates out of range' };
  }
  return { ok: true, value: raw };
}

function validateRadius(raw: unknown): { ok: true; value: number } | { ok: false; reason: string } {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < PLACE_RADIUS_MIN_M || raw > PLACE_RADIUS_MAX_M) {
    return { ok: false, reason: `radiusM must be an integer in [${PLACE_RADIUS_MIN_M}, ${PLACE_RADIUS_MAX_M}]` };
  }
  return { ok: true, value: raw };
}

export function validatePlaceId(raw: string): PlaceIdValidation {
  if (!POSITIVE_INT_RE.test(raw)) return { ok: false, reason: 'invalid place id' };
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) return { ok: false, reason: 'invalid place id' };
  return { ok: true, id };
}

export function validateCreatePlace(body: unknown): CreatePlaceValidation {
  if (!isRecord(body)) return { ok: false, reason: 'body must be a JSON object' };
  for (const key of Object.keys(body)) {
    if (key === 'kind') return { ok: false, reason: 'kind cannot be set by client' };
    if (!ALLOWED_FIELDS.has(key)) return { ok: false, reason: `unknown field: ${key}` };
  }

  const name = validateName(body.name, false);
  if (!name.ok) return name;
  if (!isPlaceIcon(body.icon)) return { ok: false, reason: 'invalid icon' };

  const lat = validateCoord(body.lat, -90, 90);
  if (!lat.ok) return lat;
  const lon = validateCoord(body.lon, -180, 180);
  if (!lon.ok) return lon;

  const radiusM =
    body.radiusM === undefined ? { ok: true as const, value: DEFAULT_PLACE_RADIUS_M } : validateRadius(body.radiusM);
  if (!radiusM.ok) return radiusM;

  return {
    ok: true,
    value: {
      name: name.value as string,
      icon: body.icon,
      lat: lat.value,
      lon: lon.value,
      radiusM: radiusM.value,
    },
  };
}

export function validateUpdatePlace(body: unknown): UpdatePlaceValidation {
  if (!isRecord(body)) return { ok: false, reason: 'body must be a JSON object' };
  for (const key of Object.keys(body)) {
    if (key === 'kind') return { ok: false, reason: 'kind cannot be set by client' };
    if (!ALLOWED_FIELDS.has(key)) return { ok: false, reason: `unknown field: ${key}` };
  }

  const out: UpdatePlaceRequest = {};
  if ('name' in body) {
    const name = validateName(body.name, true);
    if (!name.ok) return name;
    out.name = name.value;
  }
  if ('icon' in body) {
    if (!isPlaceIcon(body.icon)) return { ok: false, reason: 'invalid icon' };
    out.icon = body.icon;
  }
  if ('lat' in body !== 'lon' in body) {
    return { ok: false, reason: 'lat and lon must be set together' };
  }
  if ('lat' in body && 'lon' in body) {
    const lat = validateCoord(body.lat, -90, 90);
    if (!lat.ok) return lat;
    const lon = validateCoord(body.lon, -180, 180);
    if (!lon.ok) return lon;
    out.lat = lat.value;
    out.lon = lon.value;
  }
  if ('radiusM' in body) {
    const radiusM = validateRadius(body.radiusM);
    if (!radiusM.ok) return radiusM;
    out.radiusM = radiusM.value;
  }

  return { ok: true, value: out };
}

export function validateDeletePlace(body: unknown): DeletePlaceValidation {
  if (!isRecord(body)) return { ok: false, reason: 'body must be a JSON object' };
  for (const key of Object.keys(body)) {
    if (key !== 'confirm') return { ok: false, reason: `unknown field: ${key}` };
  }
  if ('confirm' in body) {
    if (typeof body.confirm !== 'boolean') {
      return { ok: false, reason: 'confirm must be a boolean' };
    }
    return { ok: true, value: { confirm: body.confirm } };
  }
  return { ok: true, value: {} };
}

export function validateDismissSuggestion(body: unknown): DismissSuggestionValidation {
  if (!isRecord(body)) return { ok: false, reason: 'body must be a JSON object' };
  for (const key of Object.keys(body)) {
    if (key !== 'key') return { ok: false, reason: `unknown field: ${key}` };
  }
  if (typeof body.key !== 'string' || !SUGGESTION_KEY_PATTERN.test(body.key)) {
    return { ok: false, reason: 'invalid suggestion key' };
  }
  return { ok: true, value: { key: body.key } };
}

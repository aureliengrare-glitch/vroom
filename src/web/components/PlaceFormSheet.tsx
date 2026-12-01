import { useEffect, useState } from 'preact/hooks';
import {
  DEFAULT_PLACE_RADIUS_M,
  findHomePlace,
  isValidCoords,
  PLACE_ICONS,
  PLACE_NAME_MAX,
  PLACE_RADIUS_MAX_M,
  PLACE_RADIUS_MIN_M,
  type Place,
  type PlaceIcon as PlaceIconKind,
} from '../../shared/places.ts';
import { parseLatest } from '../../shared/signals.ts';
import { ApiError, apiGet } from '../api.ts';
import { useT } from '../lib/i18n.tsx';
import { useSettings } from '../lib/settings-context.tsx';
import { HapticButton } from './Haptic.tsx';
import { PLACE_ICON_LABEL_KEY, PlaceIcon } from './PlaceIcon.tsx';
import { PlacePickerMap } from './PlacePickerMap.tsx';
import { Sheet } from './Sheet.tsx';

export type PlaceFormMode = 'create' | 'edit' | 'set-home';

const RADIUS_PRESETS = [100, 150, 300, 500] as const;

function parseCoordInput(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function PlaceFormSheet({
  open,
  mode,
  initialPlace = null,
  initialCoords = null,
  onClose,
  onSaved,
  onDeleted,
}: {
  open: boolean;
  mode: PlaceFormMode;
  initialPlace?: Place | null;
  initialCoords?: { lat: number; lon: number } | null;
  onClose: () => void;
  onSaved?: (place: Place) => void;
  onDeleted?: () => void;
}) {
  const t = useT();
  const { saveSettings, createPlace, updatePlace, deletePlace } = useSettings();

  const isHome = mode === 'set-home' || initialPlace?.kind === 'home';

  const [name, setName] = useState('');
  const [icon, setIcon] = useState<PlaceIconKind>('pin');
  const [latInput, setLatInput] = useState('');
  const [lonInput, setLonInput] = useState('');
  const [radiusInput, setRadiusInput] = useState(String(DEFAULT_PLACE_RADIUS_M));
  const [recenterSeq, setRecenterSeq] = useState(0);
  const [locating, setLocating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmingHomeDelete, setConfirmingHomeDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setConfirmingHomeDelete(false);
    setSaving(false);
    setDeleting(false);

    if (mode === 'edit' && initialPlace) {
      setName(initialPlace.name ?? '');
      setIcon(initialPlace.icon);
      setLatInput(initialPlace.lat.toFixed(5));
      setLonInput(initialPlace.lon.toFixed(5));
      setRadiusInput(String(initialPlace.radiusM));
      setRecenterSeq((n) => n + 1);
      return;
    }

    setName('');
    setIcon(mode === 'set-home' ? 'home' : 'pin');
    setRadiusInput(String(DEFAULT_PLACE_RADIUS_M));
    if (initialCoords && isValidCoords(initialCoords.lat, initialCoords.lon)) {
      setLatInput(initialCoords.lat.toFixed(5));
      setLonInput(initialCoords.lon.toFixed(5));
      setRecenterSeq((n) => n + 1);
    } else {
      setLatInput('');
      setLonInput('');
    }
  }, [open, mode, initialPlace, initialCoords]);

  const parsedLat = parseCoordInput(latInput);
  const parsedLon = parseCoordInput(lonInput);
  const validPin =
    parsedLat !== null && parsedLon !== null && isValidCoords(parsedLat, parsedLon)
      ? { lat: parsedLat, lon: parsedLon }
      : null;
  const parsedRadius = Math.round(Number(radiusInput.trim() || DEFAULT_PLACE_RADIUS_M));
  const previewRadius =
    Number.isInteger(parsedRadius) && parsedRadius >= PLACE_RADIUS_MIN_M && parsedRadius <= PLACE_RADIUS_MAX_M
      ? parsedRadius
      : DEFAULT_PLACE_RADIUS_M;

  const handleUseCarPosition = async () => {
    setLocating(true);
    setError(null);
    try {
      const latest = await apiGet('latest');
      const parsed = parseLatest(latest.vin, latest.latest);
      if (!parsed.location) {
        setError(t('settings.carLocationMissing'));
        return;
      }
      setLatInput(parsed.location.value.lat.toFixed(5));
      setLonInput(parsed.location.value.lon.toFixed(5));
      setRecenterSeq((n) => n + 1);
    } catch {
      setError(t('settings.carLocationFailed'));
    } finally {
      setLocating(false);
    }
  };

  const mapApiError = (err: unknown, fallback: string): string => {
    if (err instanceof ApiError) {
      if (err.code === 'duplicate_name') return t('places.duplicateName');
      if (err.code === 'limit_reached') return t('places.limitReached');
      if (err.reason) return err.reason;
    }
    return fallback;
  };

  const handleSubmit = async () => {
    setError(null);
    const trimmedName = name.trim();
    if (!isHome && (trimmedName.length < 1 || trimmedName.length > PLACE_NAME_MAX)) {
      setError(t('places.nameRequired'));
      return;
    }
    if (isHome && trimmedName.length > PLACE_NAME_MAX) {
      setError(t('places.nameRequired'));
      return;
    }
    if (!validPin) {
      setError(t('places.locationRequired'));
      return;
    }
    if (!Number.isInteger(parsedRadius) || parsedRadius < PLACE_RADIUS_MIN_M || parsedRadius > PLACE_RADIUS_MAX_M) {
      setError(t('places.radiusRange'));
      return;
    }

    setSaving(true);
    try {
      let saved: Place;
      if (mode === 'set-home') {
        const res = await saveSettings({
          homeLat: validPin.lat,
          homeLon: validPin.lon,
          homeRadiusM: parsedRadius,
        });
        const home = findHomePlace(res.places);
        if (!home) throw new Error('home missing after settings save');
        if (trimmedName !== '' || icon !== 'home') {
          saved = await updatePlace(home.id, {
            name: trimmedName || null,
            icon,
          });
        } else {
          saved = home;
        }
      } else if (mode === 'edit' && initialPlace) {
        saved = await updatePlace(initialPlace.id, {
          name: isHome ? trimmedName || null : trimmedName,
          icon,
          lat: validPin.lat,
          lon: validPin.lon,
          radiusM: parsedRadius,
        });
      } else {
        saved = await createPlace({
          name: trimmedName,
          icon,
          lat: validPin.lat,
          lon: validPin.lon,
          radiusM: parsedRadius,
        });
      }
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(mapApiError(err, t('places.saveFailed')));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (confirmed: boolean) => {
    if (!initialPlace) return;
    if (initialPlace.kind === 'home' && !confirmed) {
      setConfirmingHomeDelete(true);
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await deletePlace(initialPlace.id, confirmed);
      onDeleted?.();
      onClose();
    } catch (err) {
      setError(mapApiError(err, t('places.deleteFailed')));
    } finally {
      setDeleting(false);
    }
  };

  const title =
    mode === 'set-home'
      ? t('places.setHome')
      : mode === 'edit'
        ? isHome
          ? t('places.editHome')
          : t('places.edit')
        : t('places.add');

  return (
    <Sheet
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <div class="filter-sheet-footer">
          <HapticButton class="btn filter-sheet-footer__btn" disabled={saving || deleting} onClick={onClose}>
            {t('places.cancel')}
          </HapticButton>
          <HapticButton
            class="btn btn--primary filter-sheet-footer__btn"
            disabled={saving || deleting}
            onClick={() => void handleSubmit()}
          >
            {saving ? t('common.saving') : t('places.save')}
          </HapticButton>
        </div>
      }
    >
      <div class="stack">
        <div class="stack-sm">
          <PlacePickerMap
            lat={validPin?.lat ?? null}
            lon={validPin?.lon ?? null}
            radiusM={previewRadius}
            recenterSeq={recenterSeq}
            onPick={(pickedLat, pickedLon) => {
              setLatInput(pickedLat.toFixed(5));
              setLonInput(pickedLon.toFixed(5));
              setError(null);
            }}
          />
          <div class="place-picker-bar">
            <span class="field__hint">{validPin ? t('places.tapMapHint') : t('places.pickLocation')}</span>
            <HapticButton class="chip-btn" disabled={locating} onClick={() => void handleUseCarPosition()}>
              {locating ? t('settings.locating') : t('places.useCarPosition')}
            </HapticButton>
          </div>
        </div>

        <label class="field">
          <span class="field__label">{t('places.name')}</span>
          <input
            type="text"
            maxLength={PLACE_NAME_MAX}
            placeholder={isHome ? t('common.home') : t('places.namePlaceholder')}
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
          {isHome && <span class="field__hint">{t('places.homeNameHint')}</span>}
        </label>

        <div class="field">
          <span class="field__label">{t('places.icon')}</span>
          <fieldset class="place-icon-grid" aria-label={t('places.icon')}>
            {PLACE_ICONS.map((id) => {
              const active = icon === id;
              const label = t(PLACE_ICON_LABEL_KEY[id]);
              return (
                <HapticButton
                  key={id}
                  class={active ? 'place-icon-btn place-icon-btn--active' : 'place-icon-btn'}
                  aria-pressed={active}
                  aria-label={label}
                  title={label}
                  onClick={() => setIcon(id)}
                >
                  <PlaceIcon icon={id} size={18} />
                </HapticButton>
              );
            })}
          </fieldset>
        </div>

        <div class="field">
          <span class="field__label">{t('places.radius')}</span>
          <div class="place-radius-row">
            {RADIUS_PRESETS.map((preset) => {
              const active = previewRadius === preset;
              return (
                <HapticButton
                  key={preset}
                  class={active ? 'filter-option filter-option--active' : 'filter-option'}
                  aria-pressed={active}
                  onClick={() => {
                    setRadiusInput(String(preset));
                    setRecenterSeq((n) => n + 1);
                  }}
                >
                  {t('places.radiusValue', { meters: preset })}
                </HapticButton>
              );
            })}
          </div>
          <input
            type="number"
            inputMode="numeric"
            min={PLACE_RADIUS_MIN_M}
            max={PLACE_RADIUS_MAX_M}
            step="10"
            value={radiusInput}
            onInput={(e) => setRadiusInput((e.target as HTMLInputElement).value)}
          />
        </div>

        <details class="place-advanced">
          <summary class="place-advanced__summary">{t('places.advancedCoords')}</summary>
          <div class="grid-2 place-advanced__grid">
            <label class="field">
              <span class="field__label">{t('settings.latitude')}</span>
              <input
                type="number"
                inputMode="decimal"
                step="0.00001"
                min="-90"
                max="90"
                placeholder={t('settings.notSet')}
                value={latInput}
                onInput={(e) => setLatInput((e.target as HTMLInputElement).value)}
              />
            </label>
            <label class="field">
              <span class="field__label">{t('settings.longitude')}</span>
              <input
                type="number"
                inputMode="decimal"
                step="0.00001"
                min="-180"
                max="180"
                placeholder={t('settings.notSet')}
                value={lonInput}
                onInput={(e) => setLonInput((e.target as HTMLInputElement).value)}
              />
            </label>
          </div>
        </details>

        {error && (
          <p class="auth-error" role="alert">
            {error}
          </p>
        )}

        {mode === 'edit' && initialPlace && (
          <div class="place-delete-block">
            {confirmingHomeDelete ? (
              <div class="place-confirm-box stack-sm">
                <p class="field__hint">{t('places.deleteHomeConfirm')}</p>
                <div class="settings-btn-row">
                  <HapticButton class="btn btn--danger" disabled={deleting} onClick={() => void handleDelete(true)}>
                    {t('places.confirmDelete')}
                  </HapticButton>
                  <HapticButton class="btn" disabled={deleting} onClick={() => setConfirmingHomeDelete(false)}>
                    {t('places.cancel')}
                  </HapticButton>
                </div>
              </div>
            ) : (
              <HapticButton
                class="btn btn--danger btn--full"
                disabled={saving || deleting}
                onClick={() => void handleDelete(false)}
              >
                {isHome ? t('places.deleteHome') : t('places.delete')}
              </HapticButton>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}

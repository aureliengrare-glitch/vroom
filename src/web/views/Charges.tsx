import { useEffect, useMemo, useState } from 'preact/hooks';
import { type ChargerClass, chargeCost, chargerClassLabel, classifyCharge, hasHome } from '../../shared/charging.ts';
import { matchChargePlace, placeDisplayName, resolveChargeLocationBadge } from '../../shared/places.ts';
import type { Charge } from '../../shared/upstream-types.ts';
import { apiGet } from '../api.ts';
import { HapticButton } from '../components/Haptic.tsx';
import { PlaceIcon } from '../components/PlaceIcon.tsx';
import { PullToRefresh } from '../components/PullToRefresh.tsx';
import { Sheet } from '../components/Sheet.tsx';
import {
  Badge,
  type BadgeTone,
  EmptyState,
  ErrorState,
  RefreshButton,
  SegmentedControl,
  Skeleton,
} from '../components/Ui.tsx';
import {
  durationMs,
  formatCurrency,
  formatDate,
  formatDuration,
  formatNumber,
  formatTime,
  MISSING,
} from '../lib/format.ts';
import { useT } from '../lib/i18n.tsx';
import { useSettings } from '../lib/settings-context.tsx';
import { usePolling } from '../lib/use-polling.ts';
import { navigate, ROUTES } from '../router.ts';

type FilterKind = 'all' | ChargerClass;

const FILTER_OPTIONS: {
  value: FilterKind;
  labelKey: 'charging.all' | 'charging.home' | 'charging.suc' | 'charging.dcFast' | 'charging.acOther';
}[] = [
  { value: 'all', labelKey: 'charging.all' },
  { value: 'home', labelKey: 'charging.home' },
  { value: 'supercharger', labelKey: 'charging.suc' },
  { value: 'dc', labelKey: 'charging.dcFast' },
  { value: 'ac_other', labelKey: 'charging.acOther' },
];

function classTone(cls: ChargerClass | null): BadgeTone {
  switch (cls) {
    case 'home':
      return 'ok';
    case 'supercharger':
      return 'suc';
    case 'dc':
      return 'info';
    case 'ac_other':
      return 'neutral';
    default:
      return 'neutral';
  }
}

function electricalDetail(ch: Charge): string | null {
  const parts: string[] = [];
  if (ch.fast_charger_type && ch.fast_charger_type !== 'Unknown' && ch.fast_charger_type !== 'SNA') {
    parts.push(ch.fast_charger_type === 'Combo' ? 'CCS' : ch.fast_charger_type);
  }
  if (ch.charger_class === 'supercharger' || ch.charger_class === 'dc' || ch.charger_type?.toLowerCase() === 'dc') {
    if (typeof ch.pack_voltage_v === 'number') parts.push(formatNumber(ch.pack_voltage_v, 'V', 0));
    if (typeof ch.pack_current_a === 'number') parts.push(formatNumber(Math.abs(ch.pack_current_a), 'A', 0));
  } else {
    if (typeof ch.peak_voltage_v === 'number') parts.push(formatNumber(ch.peak_voltage_v, 'V', 0));
    if (typeof ch.charge_amps === 'number') parts.push(formatNumber(ch.charge_amps, 'A', 0));
    if (typeof ch.phases === 'number' && ch.phases > 0) parts.push(`${ch.phases}-phase`);
  }
  if (ch.cable_type && ch.cable_type !== 'Unknown' && ch.cable_type !== 'SNA') {
    parts.push(ch.cable_type);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function ChargesView() {
  const t = useT();
  const { settings, places, chargeCosts, saveChargeCost } = useSettings();
  const { data, error, loading, refresh } = usePolling((signal) => apiGet('charges', { limit: 200 }, signal), 0);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [placeFilter, setPlaceFilter] = useState<number | 'all'>('all');
  const [editing, setEditing] = useState<Charge | null>(null);
  const [costInput, setCostInput] = useState('');
  const [savingCost, setSavingCost] = useState(false);
  const [costError, setCostError] = useState<string | null>(null);

  useEffect(() => {
    if (placeFilter !== 'all' && !places.some((p) => p.id === placeFilter)) {
      setPlaceFilter('all');
    }
  }, [placeFilter, places]);

  const homeLabel = t('common.home');
  const vin = data?.vin ?? '';
  const vinOverrides = useMemo(
    () => (vin ? chargeCosts.filter((o) => o.vin === vin) : chargeCosts),
    [chargeCosts, vin],
  );

  const enriched = useMemo(() => {
    const charges = data?.charges ?? [];
    return charges.map((ch) => {
      const cls = classifyCharge(ch, settings);
      const override = vinOverrides.find((o) => o.chargeId === ch.id) ?? null;
      const cost = chargeCost(ch, settings, vinOverrides);
      const matchedPlace = matchChargePlace(ch, places);
      return { charge: ch, cls, override, cost, matchedPlace };
    });
  }, [data?.charges, settings, vinOverrides, places]);

  const filtered = useMemo(
    () =>
      enriched.filter((item) => {
        if (filter !== 'all' && item.cls !== filter) return false;
        if (placeFilter !== 'all' && item.matchedPlace?.id !== placeFilter) return false;
        return true;
      }),
    [enriched, filter, placeFilter],
  );

  const summary = useMemo(() => {
    let kwh = 0;
    let cost = 0;
    let priced = 0;
    for (const item of filtered) {
      if (typeof item.charge.energy_added_kwh === 'number') kwh += item.charge.energy_added_kwh;
      if (item.cost !== null) {
        cost += item.cost.amount;
        priced += 1;
      }
    }
    return {
      sessions: filtered.length,
      kwh: Math.round(kwh * 10) / 10,
      cost: priced > 0 ? Math.round(cost * 100) / 100 : null,
      unpriced: filtered.length - priced,
    };
  }, [filtered]);

  const openCostEditor = (ch: Charge) => {
    const existing = vinOverrides.find((o) => o.chargeId === ch.id);
    setEditing(ch);
    setCostInput(existing ? String(existing.cost) : '');
    setCostError(null);
  };

  const submitCost = async (clear = false) => {
    if (!editing || !vin) return;
    setCostError(null);
    let cost: number | null = null;
    if (!clear) {
      const parsed = Number(costInput.replace(',', '.').trim());
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100_000) {
        setCostError(t('charging.invalidAmount'));
        return;
      }
      cost = Math.round(parsed * 100) / 100;
    }
    setSavingCost(true);
    try {
      await saveChargeCost({ vin, chargeId: editing.id, cost });
      setEditing(null);
    } catch {
      setCostError(t('charging.costError'));
    } finally {
      setSavingCost(false);
    }
  };

  const sessionsLabel =
    summary.sessions === 1
      ? t('charging.sessionsSubtitleOne')
      : t('charging.sessionsSubtitleOther', { count: summary.sessions });

  return (
    <PullToRefresh onRefresh={refresh} refreshing={loading && Boolean(data)}>
      <div class="view view--enter">
        <header class="view-header">
          <div>
            <h1>{t('charging.title')}</h1>
            <div class="view-subtitle num">
              {data
                ? `${sessionsLabel} · ${formatNumber(summary.kwh, 'kWh', 1)}${summary.cost !== null ? ` · ${formatCurrency(summary.cost, settings.currency)}` : ''}`
                : t('charging.history')}
            </div>
          </div>
          <RefreshButton onClick={refresh} spinning={loading} />
        </header>

        {data && enriched.length > 0 && (
          <div class="stack-sm charging-toolbar">
            <SegmentedControl
              options={FILTER_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
              value={filter}
              onChange={setFilter}
              ariaLabel={t('charging.filterType')}
            />
            {places.length > 0 && (
              <fieldset class="filter-bar" aria-label={t('places.filterByPlace')}>
                <HapticButton
                  class={placeFilter === 'all' ? 'chip-btn filter-chip filter-chip--active' : 'chip-btn filter-chip'}
                  aria-pressed={placeFilter === 'all'}
                  onClick={() => setPlaceFilter('all')}
                >
                  {t('places.allPlaces')}
                </HapticButton>
                {places.map((p) => {
                  const active = placeFilter === p.id;
                  return (
                    <HapticButton
                      key={p.id}
                      class={active ? 'chip-btn filter-chip filter-chip--active' : 'chip-btn filter-chip'}
                      aria-pressed={active}
                      onClick={() => setPlaceFilter(active ? 'all' : p.id)}
                    >
                      <PlaceIcon icon={p.icon} size={14} />
                      <span>{placeDisplayName(p, homeLabel)}</span>
                    </HapticButton>
                  );
                })}
              </fieldset>
            )}
            {!hasHome(settings) && filter === 'home' && (
              <div class="hint-banner">
                <span>{t('charging.homeNotSet')}</span>
                <HapticButton class="hint-banner__cta" onClick={() => navigate(`${ROUTES.settings}#places`)}>
                  {t('places.managePlaces')}
                </HapticButton>
              </div>
            )}
          </div>
        )}

        {loading && !data && (
          <div class="stack">
            <Skeleton height={116} />
            <Skeleton height={116} />
            <Skeleton height={116} />
          </div>
        )}

        {error && !data && <ErrorState message={t('charging.loadError')} onRetry={refresh} />}

        {data && enriched.length === 0 && (
          <EmptyState title={t('charging.noSessions')} description={t('charging.noSessionsDesc')} />
        )}

        {data && enriched.length > 0 && filtered.length === 0 && (
          <EmptyState
            title={t('charging.noMatching')}
            description={placeFilter !== 'all' ? t('charging.noMatchingPlaceDesc') : t('charging.noMatchingDesc')}
          />
        )}

        {filtered.length > 0 && (
          <div class="stack">
            {filtered.map(({ charge: ch, cls, override, cost, matchedPlace }) => {
              const dur = durationMs(ch.started_at, ch.ended_at);
              const electrical = electricalDetail(ch);
              const classText = cls ? chargerClassLabel(cls) : null;
              const locationBadge = resolveChargeLocationBadge(matchedPlace, homeLabel, ch.locality, cls, classText);

              return (
                <article key={ch.id} class="card list-card">
                  <div class="list-card__top">
                    <div>
                      <div class="list-card__date">{formatDate(ch.started_at)}</div>
                      <div class="list-card__time">
                        {formatTime(ch.started_at)} → {ch.ended_at ? formatTime(ch.ended_at) : t('charging.inProgress')}
                      </div>
                    </div>
                    <div class="list-card__right">
                      <span class="list-card__primary num">{formatNumber(ch.energy_added_kwh, 'kWh', 1)}</span>
                      <div class="list-card__badges">
                        {cls && <Badge tone={classTone(cls)}>{classText}</Badge>}
                        {locationBadge?.kind === 'place' && (
                          <Badge tone="accent">
                            <span class="place-badge-inline">
                              <PlaceIcon icon={locationBadge.place.icon} size={12} />
                              <span>{locationBadge.label}</span>
                            </span>
                          </Badge>
                        )}
                        {locationBadge?.kind === 'locality' && <Badge tone="neutral">{locationBadge.label}</Badge>}
                        {ch.status === 'open' && <Badge tone="ok">{t('charging.inProgress')}</Badge>}
                      </div>
                    </div>
                  </div>

                  <div class="list-card__metrics num">
                    <span>
                      {t('charging.duration')} {formatDuration(dur)}
                    </span>
                    <span>
                      {t('charging.power')}{' '}
                      {typeof ch.avg_power_kw === 'number'
                        ? `${t('trips.avgShort')} ${formatNumber(ch.avg_power_kw, 'kW', 1)} · ${t('charging.peakShort')} ${formatNumber(ch.max_power_kw, 'kW', 1)}`
                        : `${t('charging.peakShort')} ${formatNumber(ch.max_power_kw, 'kW', 1)}`}
                    </span>
                    <span>
                      {t('charging.battery')}{' '}
                      {ch.start_soc !== null && ch.end_soc !== null
                        ? `${formatNumber(ch.start_soc, '%', 0)}→${formatNumber(ch.end_soc, '%', 0)}`
                        : MISSING}
                    </span>
                    {electrical && <span>{electrical}</span>}
                  </div>

                  <div class="charge-cost-bar">
                    {cost !== null ? (
                      <div class="charge-cost-bar__val num">
                        <strong>{formatCurrency(cost.amount, cost.currency)}</strong>
                        {override && <span class="charge-cost-bar__tag">{t('charging.manual')}</span>}
                      </div>
                    ) : (
                      <button type="button" class="link-btn" onClick={() => navigate(ROUTES.settings)}>
                        {t('stats.setPrices')}
                      </button>
                    )}
                    {vin && (
                      <button type="button" class="link-btn" onClick={() => openCostEditor(ch)}>
                        {override ? t('charging.editCost') : t('charging.overrideCost')}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        <Sheet
          open={Boolean(editing)}
          title={t('charging.sessionCost')}
          subtitle={
            editing
              ? `${formatDate(editing.started_at)} · ${formatNumber(editing.energy_added_kwh, 'kWh', 1)}`
              : undefined
          }
          onClose={() => setEditing(null)}
        >
          {editing && (
            <form
              class="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void submitCost(false);
              }}
            >
              <label class="field">
                <span class="field__label">{t('charging.totalCost', { currency: settings.currency })}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  max="100000"
                  placeholder={t('charging.costPlaceholder')}
                  value={costInput}
                  onInput={(e) => setCostInput((e.target as HTMLInputElement).value)}
                />
              </label>
              {costError && (
                <p class="auth-error" role="alert">
                  {costError}
                </p>
              )}
              <div class="sheet-actions">
                <HapticButton type="submit" class="btn btn--primary btn--full" disabled={savingCost}>
                  {savingCost ? t('common.saving') : t('charging.saveCost')}
                </HapticButton>
                {vinOverrides.some((o) => o.chargeId === editing.id) && (
                  <HapticButton
                    class="btn btn--danger btn--full"
                    disabled={savingCost}
                    onClick={() => void submitCost(true)}
                  >
                    {t('charging.clearCost')}
                  </HapticButton>
                )}
              </div>
            </form>
          )}
        </Sheet>
      </div>
    </PullToRefresh>
  );
}

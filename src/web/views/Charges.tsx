import { apiGet } from '../api.ts';
import { Badge, EmptyState, ErrorState, RefreshButton, Skeleton } from '../components/Ui.tsx';
import { durationMs, formatDate, formatDuration, formatNumber, formatTime, MISSING } from '../lib/format.ts';
import { usePolling } from '../lib/use-polling.ts';

function chargerTone(type: string | null): 'accent' | 'info' | 'neutral' {
  if (!type) return 'neutral';
  const upper = type.toUpperCase();
  if (upper.includes('DC') || upper.includes('SUPER')) return 'accent';
  if (upper.includes('AC')) return 'info';
  return 'neutral';
}

export function ChargesView() {
  const { data, error, loading, refresh } = usePolling((signal) => apiGet('charges', { limit: 200 }, signal), 0);

  const charges = data?.charges ?? [];

  return (
    <div class="view">
      <header class="view-header">
        <div>
          <h1>Charges</h1>
          <div class="view-subtitle">
            {data ? `${charges.length} session${charges.length === 1 ? '' : 's'}` : 'History'}
          </div>
        </div>
        <RefreshButton onClick={refresh} spinning={loading} />
      </header>

      {loading && !data && (
        <div class="stack">
          <Skeleton height={104} />
          <Skeleton height={104} />
          <Skeleton height={104} />
        </div>
      )}

      {error && !data && <ErrorState message="Could not load charge sessions." onRetry={refresh} />}

      {data && charges.length === 0 && (
        <EmptyState title="No charge sessions yet" description="AC and DC charging sessions will show up here." />
      )}

      {charges.length > 0 && (
        <div class="stack">
          {charges.map((ch) => {
            const dur = durationMs(ch.started_at, ch.ended_at);
            return (
              <article key={ch.id} class="card list-card">
                <div class="list-card__top">
                  <div>
                    <div class="list-card__date">{formatDate(ch.started_at)}</div>
                    <div class="list-card__time">
                      {formatTime(ch.started_at)} → {ch.ended_at ? formatTime(ch.ended_at) : 'in progress'}
                    </div>
                  </div>
                  <div class="list-card__right">
                    <span class="list-card__primary">{formatNumber(ch.energy_added_kwh, 'kWh', 1)}</span>
                    <div class="list-card__badges">
                      {ch.charger_type && <Badge tone={chargerTone(ch.charger_type)}>{ch.charger_type}</Badge>}
                      {ch.status === 'open' && <Badge tone="ok">In progress</Badge>}
                    </div>
                  </div>
                </div>

                <div class="list-card__metrics">
                  <span>Duration: {formatDuration(dur)}</span>
                  <span>Peak power: {formatNumber(ch.max_power_kw, 'kW', 1)}</span>
                  <span>
                    Battery:{' '}
                    {ch.start_soc !== null && ch.end_soc !== null
                      ? `${formatNumber(ch.start_soc, '%', 0)} → ${formatNumber(ch.end_soc, '%', 0)}`
                      : MISSING}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

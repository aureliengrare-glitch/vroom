import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { haversineM } from '../../shared/charging.ts';
import { matchPlace, matchSentryPlace, placeDisplayName, resolvePlaceLabel } from '../../shared/places.ts';
import { parseLatest } from '../../shared/signals.ts';
import type { LatestResponse, ParkingSession, SentryEvent } from '../../shared/upstream-types.ts';
import { apiGet } from '../api.ts';
import { HapticButton } from '../components/Haptic.tsx';
import { Badge, ErrorState, RefreshButton, RelativeTime } from '../components/Ui.tsx';
import { formatDateTime, formatNumber } from '../lib/format.ts';
import { useT } from '../lib/i18n.tsx';
import { DARK_STYLE_URL, DEFAULT_CENTER, DEFAULT_ZOOM } from '../lib/map.ts';
import maplibregl, { markerElement } from '../lib/maplibre.ts';
import { useSettings } from '../lib/settings-context.tsx';
import { usePolling } from '../lib/use-polling.ts';
import { navigate, ROUTES, useLocationSearch } from '../router.ts';

const POLL_MS = 30_000;
const CAR_ZOOM = 15;
/** Distance within which a Sentry pin is offset from the car marker so both remain visible. */
const CAR_OVERLAP_M = 35;
/** Frame nearby Sentry pins together with the car on initial load (same city / metro area). */
const NEARBY_SENTRY_FRAME_M = 15_000;

interface MapBundle {
  latest: LatestResponse;
  sentry: SentryEvent[];
  parking: ParkingSession[];
}

interface SentryCluster {
  key: string;
  lat: number;
  lon: number;
  events: SentryEvent[];
  hasPanic: boolean;
  primary: SentryEvent;
}

async function fetchMapBundle(signal: AbortSignal): Promise<MapBundle> {
  const latest = await apiGet('latest', {}, signal);
  const [sentryRes, parkingRes] = await Promise.all([
    apiGet('sentry', { limit: 100 }, signal).catch(() => ({ vin: '', events: [] })),
    apiGet('parking', { limit: 100 }, signal).catch(() => ({ vin: '', sessions: [] })),
  ]);
  return { latest, sentry: sentryRes.events, parking: parkingRes.sessions };
}

function clusterSentryEvents(events: readonly SentryEvent[]): SentryCluster[] {
  const map = new Map<string, SentryEvent[]>();
  for (const ev of events) {
    if (ev.lat === null || ev.lon === null) continue;
    const key = `${ev.lat.toFixed(4)},${ev.lon.toFixed(4)}`;
    const list = map.get(key);
    if (list) list.push(ev);
    else map.set(key, [ev]);
  }
  const clusters: SentryCluster[] = [];
  for (const [key, list] of map) {
    const first = list[0];
    if (!first || first.lat === null || first.lon === null) continue;
    const hasPanic = list.some((e) => e.kind === 'panic');
    const primary = list.find((e) => e.kind === 'panic') ?? first;
    clusters.push({ key, lat: first.lat, lon: first.lon, events: list, hasPanic, primary });
  }
  return clusters;
}

function buildSentryPinElement(cluster: SentryCluster, selected: boolean): HTMLDivElement {
  const cls = [
    'sentry-marker',
    cluster.hasPanic ? 'sentry-marker--panic' : 'sentry-marker--aware',
    selected ? 'sentry-marker--selected' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const root = document.createElement('div');
  root.className = cls;
  root.setAttribute('role', 'button');
  root.setAttribute(
    'aria-label',
    `Sentry ${cluster.hasPanic ? 'panic' : 'aware'} (${cluster.events.length} event${cluster.events.length === 1 ? '' : 's'})`,
  );

  const halo = document.createElement('span');
  halo.className = 'sentry-marker__halo';
  root.appendChild(halo);

  const dot = document.createElement('span');
  dot.className = 'sentry-marker__dot';
  dot.textContent = cluster.events.length > 1 ? String(cluster.events.length) : '!';
  root.appendChild(dot);

  return root;
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function MapView() {
  const t = useT();
  const { places } = useSettings();
  const search = useLocationSearch();
  const { data, error, loading, refresh } = usePolling(fetchMapBundle, POLL_MS);
  const status = useMemo(
    () => (data?.latest ? parseLatest(data.latest.vin, data.latest.latest) : null),
    [data?.latest],
  );
  const sentryEvents = useMemo(
    () => (data?.sentry ?? []).filter((e) => e.lat !== null && e.lon !== null),
    [data?.sentry],
  );
  const sentryClusters = useMemo(() => clusterSentryEvents(sentryEvents), [sentryEvents]);
  const parkingById = useMemo(() => {
    const m = new Map<number, ParkingSession>();
    for (const p of data?.parking ?? []) m.set(p.id, p);
    return m;
  }, [data?.parking]);

  const deepLinkSentryId = useMemo(() => {
    const raw = new URLSearchParams(search).get('sentry');
    const n = raw ? Number(raw) : Number.NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  }, [search]);

  const [showSentry, setShowSentry] = useState(true);
  const [selectedSentry, setSelectedSentry] = useState<SentryEvent | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const sentryMarkersRef = useRef<maplibregl.Marker[]>([]);
  const centeredOnceRef = useRef(false);
  const handledDeepLinkRef = useRef<number | null>(null);

  const pos = status?.location?.value ?? null;

  const selectedClusterCount = useMemo(() => {
    if (!selectedSentry || selectedSentry.lat === null || selectedSentry.lon === null) return 1;
    const key = `${selectedSentry.lat.toFixed(4)},${selectedSentry.lon.toFixed(4)}`;
    return sentryClusters.find((c) => c.key === key)?.events.length ?? 1;
  }, [selectedSentry, sentryClusters]);

  const selectedPlaceName = useMemo(() => {
    if (!selectedSentry) return null;
    const linkedParking = selectedSentry.parking_session_id
      ? parkingById.get(selectedSentry.parking_session_id)
      : undefined;
    return resolvePlaceLabel(
      matchSentryPlace(selectedSentry, places),
      t('common.home'),
      selectedSentry.locality ?? linkedParking?.locality,
      linkedParking?.place_name ?? null,
    );
  }, [selectedSentry, parkingById, places, t]);

  const currentPlaceName = useMemo(() => {
    if (!pos) return null;
    const matched = matchPlace(pos.lat, pos.lon, places);
    return matched ? placeDisplayName(matched, t('common.home')) : null;
  }, [pos, places, t]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = new maplibregl.Map({
      container: el,
      style: DARK_STYLE_URL,
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      attributionControl: false,
    });
    // Attribution (OpenFreeMap / OpenMapTiles / OpenStreetMap) is required. MapLibre's default
    // bottom-right corner sits under the fixed tab bar and the position card, so it goes top-left.
    map.addControl(new maplibregl.AttributionControl(), 'top-left');
    mapRef.current = map;

    const raf = requestAnimationFrame(() => map.resize());
    const onResize = () => map.resize();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') map.resize();
    };
    addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelAnimationFrame(raf);
      removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      for (const m of sentryMarkersRef.current) m.remove();
      sentryMarkersRef.current = [];
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
      centeredOnceRef.current = false;
      handledDeepLinkRef.current = null;
    };
  }, []);

  // Place/update live car marker and perform initial camera framing (car + nearby Sentry pins).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pos) return;
    const lngLat: [number, number] = [pos.lon, pos.lat];

    if (!markerRef.current) {
      markerRef.current = new maplibregl.Marker({
        element: markerElement('car-marker', 'car-marker__halo', 'car-marker__dot'),
      })
        .setLngLat(lngLat)
        .addTo(map);
    } else {
      markerRef.current.setLngLat(lngLat);
    }

    if (!centeredOnceRef.current && deepLinkSentryId === null) {
      const nearby = showSentry
        ? sentryClusters.filter((c) => haversineM(pos.lat, pos.lon, c.lat, c.lon) <= NEARBY_SENTRY_FRAME_M)
        : [];
      const distinctAway = nearby.filter((c) => haversineM(pos.lat, pos.lon, c.lat, c.lon) > CAR_OVERLAP_M);
      if (distinctAway.length > 0) {
        const bounds = new maplibregl.LngLatBounds().extend(lngLat);
        for (const c of nearby) bounds.extend([c.lon, c.lat]);
        const camera = map.cameraForBounds(bounds, {
          padding: { top: 96, bottom: 168, left: 56, right: 56 },
          maxZoom: CAR_ZOOM,
        });
        if (camera) map.jumpTo(camera);
        else map.jumpTo({ center: lngLat, zoom: CAR_ZOOM });
      } else {
        map.jumpTo({ center: lngLat, zoom: CAR_ZOOM });
      }
      centeredOnceRef.current = true;
    }
  }, [pos, deepLinkSentryId, sentryClusters, showSentry]);

  // Render clustered Sentry event pins above tiles & car marker (with offset when overlapping car).
  useEffect(() => {
    const map = mapRef.current;
    for (const m of sentryMarkersRef.current) m.remove();
    sentryMarkersRef.current = [];
    if (!map || !showSentry) return;

    for (const cluster of sentryClusters) {
      const isSelected = Boolean(selectedSentry && cluster.events.some((e) => e.id === selectedSentry.id));
      const overlapsCar = Boolean(pos && haversineM(pos.lat, pos.lon, cluster.lat, cluster.lon) <= CAR_OVERLAP_M);
      const el = buildSentryPinElement(cluster, isSelected);
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        setSelectedSentry(cluster.primary);
        map.easeTo({
          center: [cluster.lon, cluster.lat],
          zoom: Math.max(map.getZoom(), CAR_ZOOM),
          duration: prefersReducedMotion() ? 0 : 350,
        });
      });
      const marker = new maplibregl.Marker({
        element: el,
        offset: overlapsCar ? [24, -20] : [0, 0],
      })
        .setLngLat([cluster.lon, cluster.lat])
        .addTo(map);
      sentryMarkersRef.current.push(marker);
    }
  }, [sentryClusters, showSentry, selectedSentry, pos]);

  // Fly to and highlight deep-linked Sentry event (?sentry=<id>).
  useEffect(() => {
    if (deepLinkSentryId === null || sentryEvents.length === 0) return;
    if (handledDeepLinkRef.current === deepLinkSentryId) return;
    const match = sentryEvents.find((e) => e.id === deepLinkSentryId);
    if (!match || match.lat === null || match.lon === null) return;
    setShowSentry(true);
    setSelectedSentry(match);
    handledDeepLinkRef.current = deepLinkSentryId;
    const map = mapRef.current;
    if (map) {
      const target: [number, number] = [match.lon, match.lat];
      if (!centeredOnceRef.current || prefersReducedMotion()) {
        map.jumpTo({ center: target, zoom: CAR_ZOOM });
      } else {
        map.flyTo({ center: target, zoom: Math.max(map.getZoom(), CAR_ZOOM), duration: 450 });
      }
      centeredOnceRef.current = true;
    }
  }, [deepLinkSentryId, sentryEvents]);

  const recenter = () => {
    const map = mapRef.current;
    if (!map) return;
    setSelectedSentry(null);
    if (pos) {
      map.easeTo({
        center: [pos.lon, pos.lat],
        zoom: Math.max(map.getZoom(), CAR_ZOOM),
        duration: prefersReducedMotion() ? 0 : 350,
      });
    } else {
      map.easeTo({ center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM, duration: prefersReducedMotion() ? 0 : 350 });
    }
  };

  return (
    <div class="map-view">
      <div ref={containerRef} class="map-canvas" />

      <div class="map-controls">
        {sentryEvents.length > 0 && (
          <HapticButton
            class={showSentry ? 'btn map-btn map-btn--active' : 'btn map-btn'}
            aria-pressed={showSentry}
            onClick={() => {
              setShowSentry((prev) => {
                if (prev) setSelectedSentry(null);
                return !prev;
              });
            }}
          >
            Sentry ({sentryEvents.length})
          </HapticButton>
        )}
        <HapticButton class="btn map-btn" onClick={recenter}>
          {t('map.recenter')}
        </HapticButton>
        <RefreshButton onClick={refresh} spinning={loading} />
      </div>

      <div class="map-overlay">
        {selectedSentry ? (
          <div class="map-card">
            <div class="map-card__row">
              <Badge tone={selectedSentry.kind === 'panic' ? 'danger' : 'warn'}>
                {selectedSentry.kind === 'panic' ? t('map.sentryPanic') : t('map.sentryAware')}
              </Badge>
              <strong>{selectedPlaceName ?? formatDateTime(selectedSentry.ts)}</strong>
              {selectedClusterCount > 1 && (
                <Badge tone="neutral">{t('map.eventsCount', { count: selectedClusterCount })}</Badge>
              )}
            </div>
            <div class="map-card__sub">
              <span>{formatDateTime(selectedSentry.ts)}</span>
              <span>·</span>
              <RelativeTime iso={selectedSentry.ts} />
            </div>
            <div class="map-card__actions">
              <HapticButton class="link-btn" onClick={() => navigate(`${ROUTES.sentry}?event=${selectedSentry.id}`)}>
                {t('map.openSentryLog')} →
              </HapticButton>
              <HapticButton class="link-btn" onClick={() => setSelectedSentry(null)}>
                {t('common.close')}
              </HapticButton>
            </div>
          </div>
        ) : error && !status ? (
          <ErrorState message={t('map.locationUnavailable')} onRetry={refresh} />
        ) : (
          <div class="map-card">
            <div class="map-card__row">
              <strong>{currentPlaceName ?? t('map.currentLocation')}</strong>
              {status?.gear && <Badge tone="neutral">{status.gear.value}</Badge>}
              {status?.speedKmh && status.speedKmh.value > 0 && (
                <Badge tone="info">{formatNumber(status.speedKmh.value, 'km/h', 0)}</Badge>
              )}
            </div>
            <div class="map-card__sub">
              {pos ? (
                <RelativeTime iso={status?.location?.updatedAt ?? status?.lastUpdate} />
              ) : (
                <span>{t('map.locationUnknown')}</span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

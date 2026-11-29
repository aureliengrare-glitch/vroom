import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { formatRelative } from '../lib/format.ts';

export function Card({
  title,
  right,
  className = '',
  children,
}: {
  title?: string;
  right?: ComponentChildren;
  className?: string;
  children: ComponentChildren;
}) {
  return (
    <section class={`card ${className}`.trim()}>
      {(title || right) && (
        <header class="card__header">
          {title && <h2 class="card__title">{title}</h2>}
          {right && <div class="card__right">{right}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function StatTile({ label, value, sub }: { label: string; value: string; sub?: string | null }) {
  return (
    <div class="stat-tile">
      <span class="stat-tile__label">{label}</span>
      <span class="stat-tile__value">{value}</span>
      {sub && <span class="stat-tile__sub">{sub}</span>}
    </div>
  );
}

export type BadgeTone = 'neutral' | 'ok' | 'warn' | 'accent' | 'info';

export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ComponentChildren }) {
  return <span class={`badge badge--${tone}`}>{children}</span>;
}

export function EmptyState({ title, description }: { title: string; description?: string }) {
  return (
    <div class="empty-state">
      <div class="empty-state__dot" aria-hidden="true" />
      <p class="empty-state__title">{title}</p>
      {description && <p class="empty-state__desc">{description}</p>}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div class="error-state" role="alert">
      <p class="error-state__msg">{message}</p>
      {onRetry && (
        <button type="button" class="btn" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function Skeleton({ height = 72 }: { height?: number }) {
  return <div class="skeleton" style={{ height: `${height}px` }} aria-hidden="true" />;
}

export function RelativeTime({ iso, prefix = '' }: { iso: string | null | undefined; prefix?: string }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const text = formatRelative(iso, now);
  return <span>{prefix ? `${prefix} ${text}` : text}</span>;
}

export function OfflineBanner() {
  const [offline, setOffline] = useState(() => (typeof navigator !== 'undefined' ? !navigator.onLine : false));

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    addEventListener('online', onOnline);
    addEventListener('offline', onOffline);
    return () => {
      removeEventListener('online', onOnline);
      removeEventListener('offline', onOffline);
    };
  }, []);

  if (!offline) return null;
  return (
    <div class="offline-banner" role="status">
      Offline — live data unavailable
    </div>
  );
}

export function RefreshButton({ onClick, spinning = false }: { onClick: () => void; spinning?: boolean }) {
  return (
    <button type="button" class="icon-btn" onClick={onClick} aria-label="Refresh" title="Refresh">
      <svg
        class={spinning ? 'spin' : ''}
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
        <polyline points="21 3 21 9 15 9" />
      </svg>
    </button>
  );
}

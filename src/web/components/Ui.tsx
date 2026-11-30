import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { formatRelative } from '../lib/format.ts';
import { useT } from '../lib/i18n.tsx';
import { HapticButton } from './Haptic.tsx';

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
      <span class="stat-tile__value num">{value}</span>
      {sub && <span class="stat-tile__sub">{sub}</span>}
    </div>
  );
}

export type BadgeTone = 'neutral' | 'ok' | 'warn' | 'danger' | 'accent' | 'info' | 'suc';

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
  const t = useT();
  return (
    <div class="error-state" role="alert">
      <p class="error-state__msg">{message}</p>
      {onRetry && (
        <HapticButton class="btn" onClick={onRetry}>
          {t('common.retry')}
        </HapticButton>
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
  const t = useT();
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
      {t('common.offline')}
    </div>
  );
}

export function RefreshButton({ onClick, spinning = false }: { onClick: () => void; spinning?: boolean }) {
  const t = useT();
  return (
    <HapticButton class="icon-btn" onClick={onClick} aria-label={t('common.refresh')} title={t('common.refresh')}>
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
    </HapticButton>
  );
}

export function SettingsButton({ onClick }: { onClick: () => void }) {
  const t = useT();
  return (
    <HapticButton class="icon-btn" onClick={onClick} aria-label={t('common.settings')} title={t('common.settings')}>
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.9"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    </HapticButton>
  );
}

export function FiltersButton({
  onClick,
  count = 0,
  expanded = false,
}: {
  onClick: () => void;
  count?: number;
  expanded?: boolean;
}) {
  const t = useT();
  const label = count > 0 ? t('common.filtersActive', { count }) : t('common.filters');
  return (
    <HapticButton
      class={count > 0 ? 'icon-btn icon-btn--active' : 'icon-btn'}
      onClick={onClick}
      aria-label={label}
      title={t('common.filters')}
      aria-haspopup="dialog"
      aria-expanded={expanded}
    >
      <svg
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
        <line x1="4" y1="6" x2="20" y2="6" />
        <line x1="7" y1="12" x2="17" y2="12" />
        <line x1="10" y1="18" x2="14" y2="18" />
      </svg>
      {count > 0 && (
        <span class="icon-btn__badge num" aria-hidden="true">
          {count}
        </span>
      )}
    </HapticButton>
  );
}

export function ChevronRight() {
  return (
    <svg
      class="chevron"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

/** iOS-style segmented control with haptic ticks on selection. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
}) {
  return (
    <div class="segmented" role="tablist" aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <HapticButton
            key={opt.value}
            role="tab"
            aria-selected={active}
            wrapClassName="segmented__wrap"
            class={active ? 'segmented__btn segmented__btn--active' : 'segmented__btn'}
            onClick={() => {
              if (!active) onChange(opt.value);
            }}
          >
            {opt.label}
          </HapticButton>
        );
      })}
    </div>
  );
}

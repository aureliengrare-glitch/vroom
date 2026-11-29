import type { JSX } from 'preact';
import { navigate, ROUTES, type RoutePath } from '../router.ts';
import { HapticButton } from './Haptic.tsx';

interface TabDef {
  path: RoutePath;
  label: string;
  icon: () => JSX.Element;
}

const TABS: TabDef[] = [
  {
    path: ROUTES.car,
    label: 'Car',
    icon: () => (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M5 13l1.8-4.5A2 2 0 0 1 8.65 7.2h6.7a2 2 0 0 1 1.85 1.3L19 13" />
        <path d="M3 13h18v4a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-1H6v1a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4z" />
        <circle cx="7.2" cy="14.6" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="16.8" cy="14.6" r="0.9" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  {
    path: ROUTES.map,
    label: 'Map',
    icon: () => (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M12 21s-6-5.686-6-10a6 6 0 1 1 12 0c0 4.314-6 10-6 10z" />
        <circle cx="12" cy="11" r="2.2" />
      </svg>
    ),
  },
  {
    path: ROUTES.trips,
    label: 'Trips',
    icon: () => (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <circle cx="6" cy="18" r="2.4" />
        <circle cx="18" cy="6" r="2.4" />
        <path d="M8.5 18H13a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h4.5" />
      </svg>
    ),
  },
  {
    path: ROUTES.charging,
    label: 'Charging',
    icon: () => (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
      </svg>
    ),
  },
  {
    path: ROUTES.stats,
    label: 'Stats',
    icon: () => (
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <line x1="18" y1="20" x2="18" y2="10" />
        <line x1="12" y1="20" x2="12" y2="4" />
        <line x1="6" y1="20" x2="6" y2="14" />
      </svg>
    ),
  },
];

/** Translucent iOS-style bottom tab bar, using buttons so iOS switch haptics fire on tap. */
export function TabBar({ route }: { route: RoutePath }) {
  return (
    <nav class="tabbar" aria-label="Main navigation">
      {TABS.map((t) => {
        const active =
          route === t.path ||
          (t.path === ROUTES.charging && route === ROUTES.charges) ||
          (t.path === ROUTES.trips && (route === ROUTES.parking || route === ROUTES.sentry));
        return (
          <HapticButton
            key={t.path}
            wrapClassName="tab-wrap"
            class={active ? 'tab tab--active' : 'tab'}
            aria-current={active ? 'page' : undefined}
            onClick={() => navigate(t.path)}
          >
            <span class="tab__icon">{t.icon()}</span>
            <span class="tab__label">{t.label}</span>
          </HapticButton>
        );
      })}
    </nav>
  );
}

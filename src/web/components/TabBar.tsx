import type { JSX } from 'preact';
import { navigate, ROUTES, type RoutePath } from '../router.ts';

interface TabDef {
  path: RoutePath;
  label: string;
  icon: () => JSX.Element;
}

const TABS: TabDef[] = [
  {
    path: ROUTES.live,
    label: 'Status',
    icon: () => (
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <rect x="2" y="7" width="18" height="10" rx="2" />
        <line x1="22" y1="10" x2="22" y2="14" />
        <line x1="6" y1="11" x2="6" y2="13" />
        <line x1="10" y1="11" x2="10" y2="13" />
      </svg>
    ),
  },
  {
    path: ROUTES.map,
    label: 'Map',
    icon: () => (
      <svg
        width="20"
        height="20"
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
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <circle cx="6" cy="18" r="2.5" />
        <circle cx="18" cy="6" r="2.5" />
        <path d="M8.5 18H13a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h4.5" />
      </svg>
    ),
  },
  {
    path: ROUTES.charges,
    label: 'Charges',
    icon: () => (
      <svg
        width="20"
        height="20"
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
        width="20"
        height="20"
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

/** Bottom tab bar, padded with env(safe-area-inset-bottom). */
export function TabBar({ route }: { route: RoutePath }) {
  return (
    <nav class="tabbar" aria-label="Main navigation">
      {TABS.map((t) => (
        <a
          key={t.path}
          href={t.path}
          class={route === t.path ? 'tab tab--active' : 'tab'}
          aria-current={route === t.path ? 'page' : undefined}
          onClick={(e) => {
            e.preventDefault();
            navigate(t.path);
          }}
        >
          <span class="tab__icon">{t.icon()}</span>
          <span class="tab__label">{t.label}</span>
        </a>
      ))}
    </nav>
  );
}

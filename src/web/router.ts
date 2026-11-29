import { useEffect, useState } from 'preact/hooks';

/** Client routes (history API). Keep in sync with server/http/static.ts SPA_ROUTES. */
export const ROUTES = {
  live: '/',
  car: '/',
  map: '/map',
  trips: '/trips',
  charging: '/charging',
  /** Legacy alias kept working; normalized to /charging on load. */
  charges: '/charges',
  stats: '/stats',
  settings: '/settings',
  login: '/login',
  setup: '/setup',
} as const;
export type RoutePath = (typeof ROUTES)[keyof typeof ROUTES];

const KNOWN = new Set<string>(Object.values(ROUTES));

function normalize(pathname: string): RoutePath {
  if (pathname === ROUTES.charges) return ROUTES.charging;
  return (KNOWN.has(pathname) ? pathname : ROUTES.car) as RoutePath;
}

function current(): RoutePath {
  return normalize(location.pathname);
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (cb: () => void) => unknown;
};

export function navigate(path: RoutePath, replace = false): void {
  const target = normalize(path);
  if (location.pathname === target && !replace) return;

  const commit = () => {
    if (replace) history.replaceState(null, '', target);
    else history.pushState(null, '', target);
    dispatchEvent(new PopStateEvent('popstate'));
  };

  const doc = typeof document !== 'undefined' ? (document as DocumentWithViewTransition) : undefined;
  if (doc?.startViewTransition && !prefersReducedMotion()) {
    try {
      doc.startViewTransition(commit);
      return;
    } catch {
      // Fallback to immediate navigation if View Transitions rejects.
    }
  }
  commit();
}

export function useRoute(): RoutePath {
  const [route, setRoute] = useState<RoutePath>(current);
  useEffect(() => {
    // Normalize legacy /charges URL in the address bar without creating an extra history entry.
    if (location.pathname === ROUTES.charges) {
      history.replaceState(null, '', ROUTES.charging);
    }
    const onPop = () => setRoute(current());
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  return route;
}

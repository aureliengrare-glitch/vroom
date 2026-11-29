import { useEffect, useState } from 'preact/hooks';

/** Client routes (history API). Keep in sync with server/http/static.ts SPA_ROUTES. */
export const ROUTES = {
  live: '/',
  map: '/map',
  trips: '/trips',
  charges: '/charges',
  stats: '/stats',
  login: '/login',
  setup: '/setup',
} as const;
export type RoutePath = (typeof ROUTES)[keyof typeof ROUTES];

const KNOWN = new Set<string>(Object.values(ROUTES));

function current(): RoutePath {
  const p = location.pathname;
  return (KNOWN.has(p) ? p : ROUTES.live) as RoutePath;
}

export function navigate(path: RoutePath, replace = false): void {
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

export function useRoute(): RoutePath {
  const [route, setRoute] = useState<RoutePath>(current);
  useEffect(() => {
    const onPop = () => setRoute(current());
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  return route;
}

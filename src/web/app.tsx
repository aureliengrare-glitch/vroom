import { useCallback, useEffect, useState } from 'preact/hooks';
import type { AuthStatus } from '../shared/auth-api.ts';
import { APP_NAME, APP_SHORT_NAME, DEFAULT_LOCALE, DEFAULT_TIME_ZONE } from '../shared/brand.ts';
import { onUnauthenticated } from './api.ts';
import { getAuthStatus } from './auth.ts';
import { TabBar } from './components/TabBar.tsx';
import { ErrorState, OfflineBanner } from './components/Ui.tsx';
import { configureFormat } from './lib/format.ts';
import { navigate, ROUTES, useRoute } from './router.ts';
import { ChargesView } from './views/Charges.tsx';
import { LiveView } from './views/Live.tsx';
import { LoginView } from './views/Login.tsx';
import { MapView } from './views/Map.tsx';
import { SetupView } from './views/Setup.tsx';
import { StatsView } from './views/Stats.tsx';
import { TripsView } from './views/Trips.tsx';

export function App() {
  const route = useRoute();
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  const loadAuth = useCallback(async () => {
    setBootError(null);
    try {
      const status = await getAuthStatus();
      configureFormat({ locale: status.locale, timeZone: status.timeZone });
      setAuth(status);
    } catch {
      setBootError('Could not reach the server.');
    }
  }, []);

  useEffect(() => {
    void loadAuth();
  }, [loadAuth]);

  useEffect(() => {
    return onUnauthenticated(() => {
      setAuth((prev) => ({
        authenticated: false,
        setupRequired: prev?.setupRequired ?? false,
        canAddPasskey: false,
        appName: prev?.appName ?? APP_NAME,
        appShortName: prev?.appShortName ?? APP_SHORT_NAME,
        locale: prev?.locale ?? DEFAULT_LOCALE,
        timeZone: prev?.timeZone ?? DEFAULT_TIME_ZONE,
      }));
      navigate(ROUTES.login, true);
    });
  }, []);

  const handleAuthSuccess = useCallback(async () => {
    await loadAuth();
    navigate(ROUTES.live, true);
  }, [loadAuth]);

  const handleLogout = useCallback(() => {
    setAuth((prev) => ({
      authenticated: false,
      setupRequired: prev?.setupRequired ?? false,
      canAddPasskey: false,
      appName: prev?.appName ?? APP_NAME,
      appShortName: prev?.appShortName ?? APP_SHORT_NAME,
      locale: prev?.locale ?? DEFAULT_LOCALE,
      timeZone: prev?.timeZone ?? DEFAULT_TIME_ZONE,
    }));
    navigate(ROUTES.login, true);
  }, []);

  if (bootError && !auth) {
    return (
      <div class="shell">
        <OfflineBanner />
        <div class="view view--center">
          <ErrorState message={bootError} onRetry={loadAuth} />
        </div>
      </div>
    );
  }

  if (!auth) {
    return (
      <div class="shell">
        <OfflineBanner />
        <div class="view view--center">
          <output class="boot-spinner" aria-label="Loading" />
        </div>
      </div>
    );
  }

  if (route === ROUTES.setup || auth.setupRequired) {
    return (
      <div class="shell">
        <OfflineBanner />
        <SetupView appName={auth.appName} setupRequired={auth.setupRequired} onSuccess={handleAuthSuccess} />
      </div>
    );
  }

  if (!auth.authenticated || route === ROUTES.login) {
    return (
      <div class="shell">
        <OfflineBanner />
        <LoginView appName={auth.appName} onSuccess={handleAuthSuccess} />
      </div>
    );
  }

  const isMap = route === ROUTES.map;

  return (
    <div class="shell">
      <OfflineBanner />
      <main class={isMap ? 'content content--map' : 'content'}>
        {route === ROUTES.live && <LiveView />}
        {route === ROUTES.map && <MapView />}
        {route === ROUTES.trips && <TripsView />}
        {route === ROUTES.charges && <ChargesView />}
        {route === ROUTES.stats && <StatsView authStatus={auth} onLogout={handleLogout} />}
      </main>
      <TabBar route={route} />
    </div>
  );
}

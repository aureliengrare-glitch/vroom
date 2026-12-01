import { Hono } from 'hono';
import type { SettingsResponse } from '../../shared/settings.ts';
import { readJsonBody } from '../http/body.ts';
import type { AppEnv } from '../http/env.ts';
import type { PlacesStore } from '../places/store.ts';
import type { SettingsStore } from './store.ts';
import { validateChargeCost, validateSettingsPatch } from './validate.ts';

/**
 * Owner settings, behind the /api/* session check and (for POST) the CSRF guard mounted in app.ts.
 * Mounted before the upstream proxy so /api/settings and /api/charge-costs are never treated as
 * upstream endpoint names. Bodies are hand-validated (see validate.ts): 400 {error:"bad_request"}
 * with the reason on the first problem and nothing stored.
 */
export function settingsRoutes(deps: {
  settings: SettingsStore;
  places: PlacesStore;
  now: () => number;
}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const respond = (): SettingsResponse => ({
    settings: deps.settings.get(),
    chargeCosts: deps.settings.listChargeCosts(),
    places: deps.places.list(),
    dismissedSuggestions: deps.places.listDismissedSuggestions(),
  });

  app.get('/settings', (c) => c.json(respond()));

  app.post('/settings', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const validated = validateSettingsPatch(body.body);
    if (!validated.ok) return c.json({ error: 'bad_request', reason: validated.reason }, 400);
    deps.settings.update(validated.patch, deps.now());
    return c.json(respond());
  });

  app.post('/charge-costs', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const validated = validateChargeCost(body.body);
    if (!validated.ok) return c.json({ error: 'bad_request', reason: validated.reason }, 400);
    const { vin, chargeId, cost } = validated.request;
    deps.settings.setChargeCost(vin, chargeId, cost, deps.now());
    return c.json(respond());
  });

  return app;
}

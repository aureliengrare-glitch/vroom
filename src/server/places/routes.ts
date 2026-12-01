import { Hono } from 'hono';
import { readJsonBody } from '../http/body.ts';
import type { AppEnv } from '../http/env.ts';
import type { SettingsStore } from '../settings/store.ts';
import type { PlacesStore } from './store.ts';
import {
  validateCreatePlace,
  validateDeletePlace,
  validateDismissSuggestion,
  validatePlaceId,
  validateUpdatePlace,
} from './validate.ts';

/**
 * Authenticated named-places API (/api/places*).
 * Mounted under /api behind no-store, rate limiting, requireSession, and CSRF origin+JSON guards
 * for POST/PATCH/DELETE. Never logs coordinates or includes them in error messages.
 */
export function placesRoutes(deps: { places: PlacesStore; settings: SettingsStore; now: () => number }): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/places', (c) =>
    c.json({
      places: deps.places.list(),
      dismissedSuggestions: deps.places.listDismissedSuggestions(),
    }),
  );

  app.post('/places', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const validated = validateCreatePlace(body.body);
    if (!validated.ok) return c.json({ error: 'bad_request', reason: validated.reason }, 400);

    const result = deps.places.create(validated.value, deps.now());
    if (!result.ok) {
      if (result.error === 'duplicate_name') {
        return c.json({ error: 'duplicate_name', reason: 'A place with this name already exists.' }, 409);
      }
      return c.json({ error: 'limit_reached', reason: 'Maximum number of places reached.' }, 409);
    }

    return c.json(
      {
        place: result.place,
        places: deps.places.list(),
        settings: deps.settings.get(),
      },
      201,
    );
  });

  app.post('/places/dismissed-suggestions', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const validated = validateDismissSuggestion(body.body);
    if (!validated.ok) return c.json({ error: 'bad_request', reason: validated.reason }, 400);
    deps.places.dismissSuggestion(validated.value.key, deps.now());
    return c.json({ dismissedSuggestions: deps.places.listDismissedSuggestions() });
  });

  app.patch('/places/:id', async (c) => {
    const idCheck = validatePlaceId(c.req.param('id'));
    if (!idCheck.ok) return c.json({ error: 'bad_request', reason: idCheck.reason }, 400);

    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const validated = validateUpdatePlace(body.body);
    if (!validated.ok) return c.json({ error: 'bad_request', reason: validated.reason }, 400);

    const result = deps.places.update(idCheck.id, validated.value, deps.now());
    if (!result.ok) {
      if (result.error === 'not_found') return c.json({ error: 'not_found' }, 404);
      if (result.error === 'duplicate_name') {
        return c.json({ error: 'duplicate_name', reason: 'A place with this name already exists.' }, 409);
      }
      return c.json({ error: 'bad_request', reason: 'name is required' }, 400);
    }

    return c.json({
      place: result.place,
      places: deps.places.list(),
      settings: deps.settings.get(),
    });
  });

  app.delete('/places/:id', async (c) => {
    const idCheck = validatePlaceId(c.req.param('id'));
    if (!idCheck.ok) return c.json({ error: 'bad_request', reason: idCheck.reason }, 400);

    const body = await readJsonBody(c);
    if (!body.ok) return body.response;
    const validated = validateDeletePlace(body.body);
    if (!validated.ok) return c.json({ error: 'bad_request', reason: validated.reason }, 400);

    const result = deps.places.delete(idCheck.id, validated.value.confirm === true, deps.now());
    if (!result.ok) {
      if (result.error === 'not_found') return c.json({ error: 'not_found' }, 404);
      return c.json({ error: 'confirm_required', reason: 'Deleting Home requires confirmation.' }, 400);
    }

    return c.json({
      deleted: true,
      places: deps.places.list(),
      settings: deps.settings.get(),
    });
  });

  return app;
}

import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { MemoryChallengeStore } from './auth/challenges.ts';
import { SessionManager } from './auth/sessions.ts';
import { SetupPairingService } from './auth/setup-pairing.ts';
import { openAuthDatabase, SqliteAuthStore } from './auth/store.ts';
import { SimpleWebAuthnService } from './auth/webauthn.ts';
import { type Config, ConfigError, loadConfig } from './config.ts';
import { createLogger } from './logger.ts';
import { FetchUpstreamClient } from './proxy/upstream.ts';
import { SqliteSettingsStore } from './settings/store.ts';

function main(): void {
  let config: Config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Configuration error: ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const logger = createLogger(config.logLevel);
  if (config.allowPublicBind) {
    logger.warn('ALLOW_PUBLIC_BIND=1: listening on a non-private address', { host: config.host });
  }
  const now = Date.now;
  const db = openAuthDatabase(config.dataDir);
  const store = new SqliteAuthStore(db);
  const settings = new SqliteSettingsStore(db);

  const app = createApp({
    config,
    logger,
    store,
    settings,
    setupPairing: new SetupPairingService({ store, now }),
    sessions: new SessionManager({
      store,
      ttlDays: config.sessionTtlDays,
      renewAfterHours: config.sessionRenewAfterHours,
      now,
    }),
    challenges: new MemoryChallengeStore(now),
    webauthn: new SimpleWebAuthnService({ rpId: config.rpId, rpName: config.rpName, origin: config.origin }),
    upstream: new FetchUpstreamClient(config.upstreamUrl, config.upstreamTimeoutMs),
    serveStatic: config.serveStatic,
  });

  store.purgeExpired(now());
  const purgeInterval = setInterval(() => {
    store.purgeExpired(now());
  }, 60 * 60_000);
  purgeInterval.unref();

  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
    logger.info('listening', { host: info.address, port: info.port, origin: config.origin, rpId: config.rpId });
    if (store.countPasskeys() === 0) {
      logger.warn(
        'no passkey registered yet: open /setup on the owner device and approve the code via `approve-setup`',
      );
    }
  });

  const shutdown = () => {
    server.close(() => {
      store.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();

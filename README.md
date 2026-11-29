# Vroom

Self-hosted PWA dashboard for Tesla vehicles only.

Vroom is a private, single-user dashboard for **Tesla vehicles only** (Model 3, Model Y, Model S, Model X, and Cybertruck). It shows live vehicle insights, a map, enriched trips, charging sessions with costs, monthly stats, and battery health, using the official [Tesla Fleet API](https://developer.tesla.com/docs/fleet-api) and [Fleet Telemetry](https://developer.tesla.com/docs/fleet-api/fleet-telemetry). It does not work with other car brands. A small Node.js server (Hono + `node:sqlite`) authenticates the owner with a passkey (WebAuthn / Face ID), stores owner settings locally, and proxies a fixed set of read-only queries to a local telemetry API.

**Vroom is an independent project, not affiliated with or endorsed by Tesla, Inc. Tesla is a trademark of Tesla, Inc.** Each person who deploys it must create and register **their own** Tesla developer application, host their own public key, pair their own virtual key, and **pay their own Fleet API usage**. Tesla’s $10/month personal-use discount may cover light streaming; see Tesla’s current billing docs and set a billing limit.

## Features

- **Car home screen & detail sheets** — vehicle nickname, live status pill, battery hero with live AC/DC charging telemetry, active navigation route, and tappable cards that open iOS-style bottom detail sheets for **Security** (lock, doors, trunks, windows, Sentry Mode), **Climate** (temperatures, HVAC, Keep/Dog/Camp mode, defrost, cabin overheat protection), **Tires** (top-down car diagram with 4 corner pressures and low-pressure warnings), **Battery & health**, and **Software & alerts** (firmware updates plus active and recent vehicle alerts).
- **Dark vector map** — the vehicle’s live position, heading, and speed on a MapLibre GL map with OpenFreeMap tiles; no API key or account needed.
- **Enriched trip history** — distance, duration, battery used, energy used (`kWh`), efficiency (`Wh/km`), average & max speed, average outside temperature, navigation destination, and an expandable mini-map.
- **Charging & cost tracking** — classifies sessions as **Home**, **Supercharger**, **DC fast**, or **AC**, shows electrical telemetry (average/peak power, voltage, amps, phases), calculates session costs from your electricity rates, and supports per-session manual cost overrides.
- **Monthly stats & battery health** — 6-month summaries (distance, efficiency, charging spend, Home vs Supercharger vs DC/AC share), daily battery health trend (`range at 100%` and pack energy), plus SoC, daily/weekly distance, and weekly energy charts.
- **iOS-first PWA feel** — 5-tab translucent bottom bar (**Car**, **Map**, **Trips**, **Charging**, **Stats**), dark-first visual system with automatic light mode, pull-to-refresh, subtle view transitions, and sparing native haptic feedback (native iOS switch ticks on iOS 18+ / `navigator.vibrate` on Android, with a Settings toggle).
- **Passkey sign-in & Settings** — WebAuthn / Face ID, no password, long-lived session, and a dedicated **Settings** screen (reached from the Car header gear button) for currency, electricity rates, Home location/radius, tire pressure threshold, haptics, and backup passkeys.
- **Self-hosted and single-user** — one small Node.js server you run yourself, plus the companion Fleet Telemetry stack in [`telemetry/`](telemetry/).

## Screenshots

<p align="center">
  <img src="docs/screenshots/car.png" alt="Car: live status pill, battery hero, security, climate, tires, battery, and software cards" width="160">
  <img src="docs/screenshots/car-tires.png" alt="Car Tires sheet: top-down tire pressure diagram and per-corner bar readings" width="160">
  <img src="docs/screenshots/map.png" alt="Map: live vehicle position on a dark vector map" width="160">
  <img src="docs/screenshots/trips.png" alt="Trips: recent trips with distance, energy, Wh/km efficiency, speed, and destination" width="160">
</p>

<p align="center">
  <img src="docs/screenshots/charging.png" alt="Charging: charger-type filter, electrical telemetry, and session cost tracking" width="160">
  <img src="docs/screenshots/stats.png" alt="Stats: monthly summary, charging share, battery health trend, and activity charts" width="160">
  <img src="docs/screenshots/settings.png" alt="Settings: charging prices, home location, tire threshold, haptics toggle, and passkeys" width="160">
  <img src="docs/screenshots/login.png" alt="Sign in: passkey sign-in screen" width="160">
</p>

<p align="center"><sub>Screenshots show the built-in mock/demo data, not a real Tesla.</sub></p>

## License

Vroom is released under the [PolyForm Noncommercial License 1.0.0](LICENSE) (see also the `Required Notice` at the top of that file). This is **source-available**, not [OSI](https://opensource.org/osd) open source: you may use, modify and share it for personal and other noncommercial purposes. **Commercial use** (including resale and paid hosting) requires a separate license from the copyright holder.

## Requirements

- **Node 24** (native TypeScript execution in dev, built-in `node:sqlite`)
- A hostname with HTTPS if you want to use passkeys on a phone (WebAuthn)

## Quick start (development, no car required)

```sh
npm install
cp .env.example .env          # optional: the defaults work locally
npm run dev:mock              # mock ingestor (:8797) + API (:8790) + Vite (:5173)
```

Open **http://localhost:5173** (use `localhost`, not `127.0.0.1`, because WebAuthn requires it).

If you prefer Docker and are on Linux, `docker compose -f docker-compose.dev.yml up` starts the same mock stack on the host network.

### Create the first passkey in dev

1. Open **http://localhost:5173**. A short code (`XXXX-XXXX`, valid 10 minutes) appears on `/setup`.
2. Approve it from a terminal:

```sh
echo <CODE> | npm run approve-setup -- -
```

(`npm run approve-setup -- <CODE>` also works, but the code is then visible in `ps`. Never approve a code you did not see on the owner’s screen.)

3. Return to the browser and confirm the passkey (valid 5 minutes after approval). To test empty trip/charge states, run `MOCK_EMPTY=1 npm run dev:mock`.

## Following a real Tesla

The dashboard talks to a **read-only** HTTP API (`UPSTREAM_URL`, default `http://127.0.0.1:8787`) with the routes `/latest`, `/trips`, `/charges`, `/alerts`, `/battery`, `/events`, `/stats` and `/health`. This repository also includes a sanitized **telemetry** stack under [`telemetry/`](telemetry/) (official `tesla/fleet-telemetry`, Mosquitto, a Python ingestor, Caddy templates, and helper scripts).

End-to-end you will need, at minimum:

1. A Tesla account and an approved [developer application](https://developer.tesla.com/)
2. A payment method and a billing limit on that application
3. Your own domain (for example a DuckDNS hostname) with HTTPS
4. An EC P-256 key pair, with the public key served at `/.well-known/appspecific/com.tesla.3p.public-key.pem`
5. The domain listed in the application’s Allowed Origins, then partner registration
6. User OAuth and virtual-key pairing (`https://tesla.com/_ak/<domain>`)
7. The telemetry stack, plus a signed `fleet_telemetry_config` (valid about one year)
8. This dashboard behind the same HTTPS hostname, without breaking the public-key route

See [docs/DEPLOY.md](docs/DEPLOY.md) and [telemetry/README.md](telemetry/README.md). A guided onboarding flow is planned later; several of those steps (Tesla’s review, payment, pairing in the Tesla app, Face ID) will always need to be done by you.

## Scripts

| Script                       | Role                                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                | API server (watch, `127.0.0.1:8790`) + Vite (`127.0.0.1:5173`), upstream = `UPSTREAM_URL`                                               |
| `npm run dev:mock`           | Same, with a mock ingestor on `127.0.0.1:8797` (`MOCK_EMPTY=1` for empty states, `MOCK_SCENARIO=driving` for active drive + navigation) |
| `npm run build`              | Compile the server (`dist/server`) and the PWA (`dist/web` + `sw.js`)                                                                   |
| `npm start`                  | Run the compiled server (`dist/server/main.js`)                                                                                         |
| `npm test`                   | Vitest suite + a check of the built service worker                                                                                      |
| `npm run typecheck`          | Typecheck Node, web and service worker                                                                                                  |
| `npm run lint`               | Biome + `typecheck`                                                                                                                     |
| `npm run approve-setup -- -` | Approve a reverse-pairing code (from stdin) for the first passkey                                                                       |
| `npm run cli -- <cmd>`       | `list-setup-requests`, `list-passkeys`, `reset-passkeys --confirm`                                                                      |

In production: `echo <CODE> | docker compose exec -T vroom node dist/server/cli.js approve-setup -` (see `docs/DEPLOY.md`).

## Configuration

Copy [`.env.example`](.env.example). Important variables:

- `ORIGIN` / `RP_ID` / `RP_NAME` — WebAuthn origin and relying party. `RP_NAME` defaults to `Vroom`.
- `APP_NAME` / `APP_SHORT_NAME` — product name shown in the PWA (defaults to `Vroom`).
- `OWNER_DISPLAY_NAME` — name stored with the single owner account (default `Owner`).
- `LOCALE` / `TIME_ZONE` — UI formatting (defaults `en-US` and `UTC`, which use 12-hour AM/PM times and month-day dates). Set `LOCALE=en-GB` and e.g. `TIME_ZONE=Europe/Madrid` for 24-hour times and day-month dates (`28 Nov 2026`).
- `UPSTREAM_URL` — read-only telemetry API, must be a loopback or private host.
- `HOST` — bind address; public and wildcard binds are refused unless `ALLOW_PUBLIC_BIND=1`.

Architecture and threat model: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Security

- The server refuses to bind `0.0.0.0`, `::`, or a public address (unless `ALLOW_PUBLIC_BIND=1`). It also refuses an `UPSTREAM_URL` that is not `http(s)` on a loopback or private host.
- Every `/api/*` endpoint requires a valid session (401 otherwise) and returns `Cache-Control: no-store`.
- The service worker caches only the static shell and never intercepts `/api/*`, `/auth/*` or `/healthz`.
- `.env` and `data/` are git-ignored. Never commit secrets, tokens, keys, certificates, or vehicle identifiers.

## Documentation

- [docs/DESIGN.md](docs/DESIGN.md) — UI/UX design system, IA, motion and haptics
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — architecture and threat model
- [docs/DEPLOY.md](docs/DEPLOY.md) — production deploy (Docker, systemd, Caddy)
- [telemetry/README.md](telemetry/README.md) — Fleet Telemetry stack
- [CHANGELOG.md](CHANGELOG.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [SECURITY.md](SECURITY.md)

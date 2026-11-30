# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.1] - 2026-11-30

### Changed

- **Trips filter chrome** — the full-width quick-filter chip row (**7 days**, **30 days**, **Home**, **Filters**) is gone so the Drives list gains a row of vertical space. A **Filters** icon button now sits in the Trips header next to Refresh (same 44px `icon-btn` target and haptic feedback, with a small badge for the number of active filters), and is hidden on the Parking and Sentry segments. Quick presets (**7 days**, **30 days**, and **Home** when Home is configured) move to the top of the existing filter sheet. When any filter or a non-default sort is active, the header subtitle becomes `12 of 86 trips · Clear`; no extra chip row is shown when nothing is active. Filter and sort state remains persisted in the `/trips` URL.

## [0.5.0] - 2026-11-30

### Added

- **Trips filters & sorting (Drives segment)** — filter and sort drives client-side on `/trips` using a horizontally scrollable quick-filter bar (**7 days**, **30 days**, **Home**, and **Filters** with active count badge), dismissible active filter chips, and an iOS-style bottom filter sheet with **Reset** and **Apply**:
  - **Period**: 7 days, 30 days, this month, this year, or a custom inclusive from/to date range — all evaluated in the configured `TIME_ZONE`.
  - **Duration & distance**: `< 15 min`, `15–60 min`, `1–3 h`, `3 h+` (open trips excluded from duration filters and duration sort), and `< 10 km`, `10–50 km`, `50–150 km`, `150+ km`.
  - **Day & time of day**: weekday vs weekend (Sat/Sun) and daytime (`07:00–19:00`) vs night in `TIME_ZONE`.
  - **Efficiency**: `< 150`, `150–200`, `> 200 Wh/km` (ignores trips without `wh_per_km` or shorter than `0.5 km`).
  - **Assisted driving**: with, without, or mostly (`≥ 50%`), hidden automatically when no trips have assisted-driving data.
  - **Home**: from home, to home, or either end at Home, matched strictly against the configured Home coordinates and radius (never Tesla navigation destination fields).
  - **Offline country**: computed 100% locally in the browser from trip start/end coordinates using bundled country boundaries (`@rapideditor/country-coder`, zero external geocoder or network calls), displayed with localized country names (`Intl.DisplayNames`) and compact cross-border badges (e.g. `ES → FR`) when start and end countries differ.
  - **Outside temperature & highway**: cold (`< 10 °C`), mild (`10–25 °C`), hot (`> 25 °C`), plus a **Highway** filter (`avg ≥ 80 km/h` or `max ≥ 110 km/h`).
  - **Sorting & URL persistence**: newest (default), oldest, longest distance, longest duration, and most efficient (missing values sort last), with all active filters and sort persisted in `/trips` query parameters so reloads and iOS back navigation restore the view.

### Changed

- **Trips fetch limit** — bumped `/api/trips` fetch on the Trips screen from `limit=200` to `limit=1000` so filters cover more history without changing the ingestor.
- **Trips subtitle & empty state** — shows `X of Y trips` while filters are active, with a dedicated **No matching trips** empty state and one-tap reset distinct from **No trips yet**.
- **Service worker** — precache namespace bumped to `shell-v5-*` so installed PWAs pick up the new app shell cleanly.

### Fixed

- **Last-known tire pressures (TPMS)** — the telemetry ingestor (`telemetry/ingestor/ingestor.py`) now keeps the last valid numeric reading and `updated_at` in `vehicle_latest` for `TpmsPressureFl`, `TpmsPressureFr`, `TpmsPressureRl`, and `TpmsPressureRr` when Tesla sends a brief empty/invalid TPMS sample at drive start or park (every raw sample is still logged in `telemetry_events`, and navigation/other signal clearing from v0.4.2 is unchanged). On the Car screen, the **Tires** card and detail sheet keep showing the last known pressure per corner, display a relative **Last seen … ago** timestamp whenever readings are stale (> 15 min) or incomplete, and never badge **All OK** when any corner is missing or stale (showing **Partial X/4** or **Last seen … ago** instead, while low-pressure and TPMS warnings continue to take priority).

## [0.4.2] - 2026-11-30

### Fixed

- **Phantom Navigation card** — the Car screen no longer keeps the **Navigation** card visible after parking or when Tesla Fleet Telemetry leaves leftover destination coordinates or arrival-energy values behind. The card now appears only for a current route while driving (`D`, `R`, or `N`) with fresh telemetry and a positive ETA or remaining distance, and shows a generic **Destination** label instead of raw coordinates whenever the destination name is missing.

## [0.4.1] - 2026-11-29

### Fixed

- **Telemetry config (`telemetry/scripts/push_telemetry_config.py`)** — `MilesSinceReset` and `SelfDrivingMilesSinceReset` now use `minimum_delta: 1` mile (was `0.5`). Tesla's `fleet_telemetry_config` endpoint rejects the whole config with HTTP 400 when these two fields have a `minimum_delta` below 1, so the v0.4.0 script could not be pushed as-is. The script now validates this before sending and exits with a clear error instead of a rejected request. Still 68 fields; sampling stays at 60 s, so fewer billed signals than the v0.4.0 value. No app or ingestor changes: dashboard and ingestor are identical to v0.4.0.

## [0.4.0] - 2026-11-29

### Added

- **Smart Web Push notifications (VAPID, iOS 16.4+ PWA)** — zero-dependency RFC 8291 (`aes128gcm`) + RFC 8292 (VAPID ES256 JWT) sender built on Node 24's `node:crypto`, plus a local rule engine that polls the read-only ingestor API every ~60 s (never calls Tesla, never wakes the car). Supports 8 notification rules (car left unlocked while parked, not plugged in at home in the evening, charging complete or interrupted, low tire pressure / TPMS warnings, windows open + Open-Meteo rain forecast with coordinates rounded to 2 decimals (~1 km), low battery, Sentry Aware / Panic, and new customer-audience Tesla vehicle alerts), per-type toggles, configurable thresholds, quiet hours in `TIME_ZONE` with critical bypass switches (default bypass for Sentry Panic only), stable dedupe, per-type cooldowns, global hourly cap, automatic 404/410 subscription cleanup, rate-limited test push, and service worker deep linking (`push` + `notificationclick`). Includes `cli vapid-generate <FILE>` to generate P-256 keys directly to a `0600` file without ever printing the private key.
- **Parking (idle / phantom) drain** — the ingestor now records `parking_sessions` between drives and charges, tracking energy lost (`EnergyRemaining` preferred, falling back to SoC × nominal pack), rated range lost (`km`), duration, `%/day` drain rate, Sentry-on minutes, HVAC-on minutes, Cabin Overheat Protection activity, low-confidence marking when asleep/interpolated, and derived likely cause (`Sentry`, `Climate`, `Overheat protect`, `Standby`), exposed via `GET /parking`. Displayed in the new **Parking** segment under Trips (`/parking`) with Sentry event count links, plus a monthly **Parking drain** card with cause breakdown on **Stats**.
- **Sentry event log (no video)** — the ingestor records `SentryMode` transitions in `sentry_events` (linked to the open parking session) and exposes `Aware` and `Panic` events via `GET /sentry`. Displayed in the new **Sentry** segment under Trips (`/sentry`) with All / Panic / Aware filters, expandable mini-maps, and interactive Sentry pins on the **Map** (`/map?sentry=<id>`). Tapping a Sentry push notification deep-links directly to that event.
- **Assisted-driving km per trip** — records `MilesSinceReset` (258) and `SelfDrivingMilesSinceReset` (259) boundaries (HW4 / firmware 2025.44.25.5+) to compute per-trip `assisted_km`, `assisted_pct`, and monthly totals, detecting and handling counter resets. Hidden completely from Trips and Stats when the vehicle has never sent the signal.
- **Settings Notifications group** — configure Web Push enrollment (with iOS Home Screen installation guidance when `PushManager` is missing), send test notifications, toggle all 8 alert types, tune thresholds, and set quiet hours.

### Changed

- **Telemetry config (`telemetry/scripts/push_telemetry_config.py`)** — keeps all 66 existing fields, adds `MilesSinceReset` and `SelfDrivingMilesSinceReset` (`60 s`, `minimum_delta: 0.5` miles — corrected to `1` in 0.4.1 — counters only change while driving, at most ~1 signal/min per field while driving and zero while parked), sets `SentryMode` to `10 s` (emits on change only) for prompt Aware/Panic capture, and adds `minimum_delta: 0.1` kWh on `EnergyRemaining` (68 fields total). **Deploy note:** push the updated telemetry config to your vehicle and restart the ingestor to start recording assisted-driving km, parking drain, and Sentry events.
- **Activity navigation** — the **Trips** tab now includes an iOS segmented control (**Drives** | **Parking** | **Sentry**) with dedicated SPA deep-link routes (`/trips`, `/parking`, `/sentry`) while keeping the 5-tab bottom bar intact.
- **Service worker** — precache namespace bumped to `shell-v4-*` with `push` and `notificationclick` handlers while preserving the strict pass-through for `/api/*`, `/auth/*`, and `/healthz`.

## [0.3.1] - 2026-11-29

### Fixed

- **iOS haptic feedback** — fixed a Preact/Safari interaction where passing `switch=""` to `<input type="checkbox">` evaluated Safari's reflected boolean `input.switch = ""` (`false`), stripping the `switch` attribute so buttons, tabs, segmented controls, and insight cards produced no haptic feedback on iPhone (both in Safari and in the installed Home Screen PWA) and the Settings **Haptics** toggle rendered as a plain checkbox. Native switch controls now set the attribute deterministically, run button actions from the switch's `change` event after WebKit completes the toggle, and preserve header icon button sizing on iOS.

### Changed

- Refreshed the README feature summary and screenshot gallery to reflect the v0.3 UI (Car, Tires detail sheet, Map, Trips, Charging, Stats, Settings, and Sign in).

## [0.3.0] - 2026-11-29

### Added

- **Car home screen & detail sheets** — redesigned home view with vehicle nickname, live status pill (`Parked` / `Driving` / `Charging`), battery hero with live AC/DC charging electrical readouts, and tappable grouped-inset cards with iOS-style bottom detail sheets for **Security** ("Car is secure" only when lock, all doors/trunks and all 4 windows are known and closed; Sentry Mode shown separately), **Climate** (inside/outside °C, HVAC state, A/C, Keep/Dog/Camp mode, defrost, cabin overheat protection), **Tires** (top-down car diagram with 4 corner pressures and soft/hard/threshold warnings), **Battery & health** (pack energy, rated range, module temperatures, heater state, daily health trend), and **Software & alerts** (pending/downloading/installing firmware updates + active & recent vehicle alerts, Customer audience first).
- **Charging costs & classification** — `/charging` (with `/charges` kept as a working alias) classifies sessions into **Home**, **Supercharger**, **DC fast**, and **AC**, displays average & peak power plus electrical telemetry (voltage, amps, phases / pack V & A), calculates session costs from configurable electricity rates, and supports per-session manual cost overrides.
- **Enriched trips** — trips now record and display energy used (`kWh`), efficiency (`Wh/km`), average and max speed (`km/h`), and average outside temperature (`°C`).
- **Monthly stats & battery health** — new 6-month monthly summary on Stats (distance, energy used, average `Wh/km`, energy charged, total charging spend, and Home / Supercharger / DC / AC share in kWh and %) alongside a daily battery health chart (`range_at_100_km` and nominal full pack kWh from samples ≥ 50% SoC).
- **Settings screen (`/settings`)** — reached from the Car header gear button; configure currency (default `EUR`), electricity rates (Home, Supercharger estimate, Other AC/DC), Home coordinates ("Use car location" button + radius, default `150 m`), cold tire low-pressure threshold (default `2.6 bar`), and Haptics toggle (default on), plus passkey management and sign-out.
- **iOS-first visual system, motion & haptics** — dark-first palette with automatic light mode (`prefers-color-scheme`), SF system typography with tabular numerals, translucent bottom tab bar, View Transitions API navigation, pull-to-refresh on scrollable screens, full `prefers-reduced-motion` support, and sparing haptic feedback using native iOS `<input type="checkbox" switch>` overlays on trusted button taps (with `navigator.vibrate` fallback on Android).
- **Expanded telemetry & ingestor** — `telemetry/scripts/push_telemetry_config.py` and `telemetry/ingestor/ingestor.py` now support TPMS pressures/warnings, doors/windows/charge port, detailed AC/DC charging fields, pack energy/temperatures, climate controls, software update progress, `VehicleName`, MQTT vehicle `alerts` (`alerts/{name}/current|history` → `GET /alerts`), and daily battery snapshots (`battery_days` → `GET /battery`). All database migrations are additive and idempotent. **Deploy note:** push the updated telemetry config to your vehicle and align any host-local copy of `push_telemetry_config.py` so the new fields start streaming.

### Changed

- Bottom navigation bar tabs are now **Car**, **Map**, **Trips**, **Charging**, and **Stats** (replacing "Status" and "Charges"; `/charges` redirects to `/charging`).
- Account controls (backup passkey, sign out) moved from Stats into **Settings**.
- Service worker precache namespace bumped to invalidate older v0.2.0 caches cleanly.

### Fixed

- Consistent **mph → km/h** conversion for `VehicleSpeed` across the ingestor and dashboard (matching Tesla Fleet Telemetry's imperial units).
- `DoorState` automatically accounts for the swapped `PassengerFront` / `DriverRear` fields on vehicle firmware older than `2024.44.32`.
- Inactive AC/DC power channels reporting `0 kW` during a charging session no longer dilute `avg_power_kw`.

## [0.2.0] - 2026-11-29

### Added

- Navigation destination from Tesla Fleet Telemetry. Trips record the last destination set while driving (`dest_name`, `dest_lat`, `dest_lon`): the Trips list shows its name and the mini-map a destination marker. The Status screen shows a Navigation card (destination, ETA, distance, battery on arrival, traffic delay) while a route is active.
- The telemetry ingestor streams `DestinationName`, `DestinationLocation`, `MinutesToArrival`, `MilesToArrival`, `ExpectedEnergyPercentAtTripArrival` and `RouteTrafficMinutesDelay`, drops stale values when Tesla reports them invalid, adds the destination columns to existing databases, and is covered by unit tests in CI. Destinations appear once the ingestor is deployed and the updated `fleet_telemetry_config` has been pushed to the vehicle (see `telemetry/README.md`).
- The app version is shown at the bottom of the Stats tab (introduced in 0.1.0; this is the first production release that displays it).

## [0.1.0] - 2026-11-29

First public release of Vroom, a self-hosted PWA dashboard for Tesla vehicles only. It does not work with other car brands. Vroom is an independent project, not affiliated with or endorsed by Tesla, Inc.

### Added

- Live vehicle status, including battery level and range, charging state, climate, lock and Sentry mode.
- Dark vector map of the vehicle's position, built with MapLibre GL and OpenFreeMap tiles (no API key or account).
- Trip history with distance, duration, battery used, and start/end coordinates on a mini-map.
- Charging session history with energy added, AC/DC, peak power and state of charge.
- Simple stats: battery level over time, distance per day and per week, and energy added per week.
- Passkey sign-in (WebAuthn / Face ID) for a single owner, with a long-lived session and optional backup passkeys.
- Installable PWA with a same-origin service worker.
- Self-hosted Node.js API (Hono) that proxies a fixed set of read-only queries to a local Fleet Telemetry stack (official `tesla/fleet-telemetry`, Mosquitto, a Python ingestor, and Caddy), included under `telemetry/`.

[Unreleased]: https://github.com/aureliengrare-glitch/vroom/compare/v0.5.1...HEAD
[0.5.1]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.5.1
[0.5.0]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.5.0
[0.4.2]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.4.2
[0.4.1]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.4.1
[0.4.0]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.4.0
[0.3.1]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.3.1
[0.3.0]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.3.0
[0.2.0]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.2.0
[0.1.0]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.1.0

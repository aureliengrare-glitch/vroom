# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/aureliengrare-glitch/vroom/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.3.1
[0.3.0]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.3.0
[0.2.0]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.2.0
[0.1.0]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.1.0

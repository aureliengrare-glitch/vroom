# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/aureliengrare-glitch/vroom/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.2.0
[0.1.0]: https://github.com/aureliengrare-glitch/vroom/releases/tag/v0.1.0

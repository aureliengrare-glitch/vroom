# Fleet Telemetry stack

This directory is a sanitized companion to Vroom. It runs the official [tesla/fleet-telemetry](https://github.com/tesla/fleet-telemetry) server, Mosquitto, a Python ingestor that writes SQLite, and an optional Caddy vhost that also serves the Tesla Fleet API public key.

Vroom is not affiliated with Tesla, Inc. You must use **your own** Tesla developer application, **your own** key pair, and **your own** hostname. You pay your own Fleet API usage. See the [Tesla Fleet API](https://developer.tesla.com/docs/fleet-api) and [Fleet Telemetry](https://developer.tesla.com/docs/fleet-api/fleet-telemetry) docs.

Do not commit `.env`, `data/`, `certs/`, tokens, private keys, or a real VIN.

## What this is not

- It is not a copy of a production deployment. Hostnames, IPs, Tailscale addresses, certificates and databases are omitted on purpose.
- Command signing (virtual key / Vehicle Command Protocol) uses the official [tesla/vehicle-command](https://github.com/tesla/vehicle-command) `tesla-http-proxy`. That binary is not bundled here; install it separately and point `scripts/push_telemetry_config.py` at it.
- A guided onboarding wizard is planned later. Tesla account review, billing, and virtual-key pairing in the Tesla app still have to be done by you.

## Layout

| Path                      | Role                                                                     |
| ------------------------- | ------------------------------------------------------------------------ |
| `docker-compose.yml`      | Mosquitto, fleet-telemetry, Caddy, ingestor                              |
| `config.json.example`     | fleet-telemetry config (copy to `config.json`)                           |
| `caddy/Caddyfile.example` | Public-key handler first, then reverse-proxy to Vroom                    |
| `generate-certs.sh`       | Private CA + server certificate whose DNS SAN equals `DOMAIN`            |
| `ingestor/`               | MQTT → SQLite + read-only HTTP API on `127.0.0.1:8787`                   |
| `scripts/`                | Push / check / query helpers, all parameterized by environment variables |

Mosquitto is configured with `allow_anonymous true` and is **not published** on the host; it is only reachable on the internal Compose network. Do not publish port 1883.

## Quick start

```sh
cd telemetry
cp .env.example .env
# Set DOMAIN and EXPECTED_VIN in .env. Never commit the real file.

cp config.json.example config.json
cp caddy/Caddyfile.example caddy/Caddyfile
# Replace example.duckdns.org with your DOMAIN in the Caddyfile.

# Place your Fleet API public key at:
#   caddy/web/.well-known/appspecific/com.tesla.3p.public-key.pem

DOMAIN=example.duckdns.org ./generate-certs.sh
docker compose up -d --build
curl -fsS http://127.0.0.1:8787/health
```

The Fleet Telemetry listener is published on host port **8443** (container 443). The hostname in the signed `fleet_telemetry_config` must match `DOMAIN`, and that name must be in the server certificate SAN.

## Pushing a telemetry config

`fleet_telemetry_config` must be signed with the Vehicle Command Protocol (about one year of validity, Tesla-capped). Typical flow:

1. Run `tesla-http-proxy` locally with your app private key (see [tesla/vehicle-command](https://github.com/tesla/vehicle-command)).
2. Export environment variables and run the helper:

```sh
export TESLA_VIN=5YJ3E1EA7KF000001          # your VIN; the value shown is a fixture
export TESLA_DOMAIN=example.duckdns.org
export TESLA_TELEMETRY_CA=./certs/ca.pem
export TESLA_TOKENS_FILE=./tokens.json     # {"access_token":"..."} , mode 600, not in git
export TESLA_HTTP_PROXY=https://localhost:4443
export TESLA_PROXY_CA=/path/to/proxy-cert.pem   # optional

python3 scripts/push_telemetry_config.py
python3 scripts/check_telemetry.py
python3 scripts/query_telemetry.py latest
```

Set a billing limit on the Tesla developer application. If the limit is hit, Tesla may remove telemetry configurations and they are not restored automatically.

Pushing a config changes what the car streams. Review the field list first; nothing in this repository pushes a config on its own.

## Streamed fields

`scripts/push_telemetry_config.py` subscribes the car to these Fleet Telemetry fields (protobuf `Field` names):

| Interval | Fields                                                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5 s      | `Gear`                                                                                                                                                                    |
| 10 s     | `Location` (`minimum_delta` 20 m), `VehicleSpeed`, `ChargeState`, `DetailedChargeState`, `Locked`                                                                         |
| 30 s     | `Soc`, `DCChargingPower`, `FastChargerPresent`, `DestinationName`, `DestinationLocation`, `MinutesToArrival`, `MilesToArrival`                                            |
| 60 s     | `Odometer`, `BatteryLevel`, `ACChargingPower`, `ACChargingEnergyIn`, `DCChargingEnergyIn`, `SentryMode`, `ExpectedEnergyPercentAtTripArrival`, `RouteTrafficMinutesDelay` |
| 120 s    | `EstBatteryRange`, `ChargeLimitSoc`, `TimeToFullCharge`, `InsideTemp`, `OutsideTemp`                                                                                      |
| 3600 s   | `Version`                                                                                                                                                                 |

`DestinationName`, `DestinationLocation`, `MinutesToArrival` and `MilesToArrival` need firmware 2024.26 or later; `ExpectedEnergyPercentAtTripArrival` and `RouteTrafficMinutesDelay` first appeared in 2024.44.25 and 2024.45.25. On older firmware they simply never arrive.

### Navigation destination

The six navigation fields describe the active route. While no destination is set, Tesla reports each of them as **invalid** instead of a typed value: the protobuf `Value` is a oneof whose `invalid` member is set. Over MQTT that arrives as a JSON `null` (current `tesla/fleet-telemetry`) or as `{"invalid": true}` (decoded records). The ingestor:

- stores an invalid or empty datum as "no value" (empty `value_text`, NULL `value_num`) in `telemetry_events` and `vehicle_latest`, so `/latest` never keeps a stale destination or ETA;
- stores `DestinationLocation.value_text` as compact JSON `{"latitude":..,"longitude":..}`, like `Location`;
- while a trip is open, copies every **valid** `DestinationName` and `DestinationLocation` to the trip's `dest_name`, `dest_lat` and `dest_lon`. A later invalid value does not overwrite them, so the trip keeps the last destination that was actually set; a new valid destination replaces it.

Not streamed on purpose: `RouteLastUpdated` (documented by Tesla as broken and returning no data), `RouteLine` (a large base64 polyline, not needed to show a destination), `OriginLocation` (trips already store `start_lat`/`start_lon`) and `MaxSpeedToReachDestinationMph` (firmware 2026.32 or later).

`dest_name`, `dest_lat` and `dest_lon` are nullable columns added after the first schema. At startup the ingestor adds any that an existing database lacks (`ALTER TABLE`, idempotent); older trips are kept and stay NULL.

## Tests

The ingestor has unit tests that use a temporary SQLite file and never connect to MQTT:

```sh
python3 -m pip install -r telemetry/ingestor/requirements.txt
python3 -m unittest discover -s telemetry/ingestor -v
```

CI runs them with the standard-library `unittest` runner on Python 3.12, as in the ingestor image.

## Read-only API

The ingestor exposes, on `127.0.0.1:8787` by default:

- `GET /health`
- `GET /latest`
- `GET /trips`
- `GET /charges`
- `GET /events?signal=Soc`
- `GET /stats`

Point Vroom’s `UPSTREAM_URL` at this API (see [docs/DEPLOY.md](../docs/DEPLOY.md)).

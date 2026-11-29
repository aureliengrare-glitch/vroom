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

## Read-only API

The ingestor exposes, on `127.0.0.1:8787` by default:

- `GET /health`
- `GET /latest`
- `GET /trips`
- `GET /charges`
- `GET /events?signal=Soc`
- `GET /stats`

Point Vroom’s `UPSTREAM_URL` at this API (see [docs/DEPLOY.md](../docs/DEPLOY.md)).

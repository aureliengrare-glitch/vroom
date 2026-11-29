#!/usr/bin/env python3
"""Print Fleet Telemetry config status for one VIN (no secrets).

Environment:
  TESLA_VIN           (required)
  TESLA_TOKENS_FILE   (required) JSON file with {"access_token": "..."}
  TESLA_FLEET_API     default https://fleet-api.prd.eu.vn.cloud.tesla.com
                      (North America: https://fleet-api.prd.na.vn.cloud.tesla.com)
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request


def require(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        print(f"ERROR: set {name}", file=sys.stderr)
        sys.exit(2)
    return value


def main() -> int:
    vin = require("TESLA_VIN")
    tokens_path = require("TESLA_TOKENS_FILE")
    base = os.environ.get(
        "TESLA_FLEET_API", "https://fleet-api.prd.eu.vn.cloud.tesla.com"
    ).rstrip("/")
    token = json.loads(open(tokens_path, encoding="utf-8").read())["access_token"]

    def get(path: str):
        req = urllib.request.Request(base + path, headers={"Authorization": "Bearer " + token})
        try:
            with urllib.request.urlopen(req, timeout=30) as response:
                return json.loads(response.read())
        except urllib.error.HTTPError as exc:
            return {"http": exc.code, "body": exc.read().decode("utf-8", "replace")[:300]}

    config = get(f"/api/1/vehicles/{vin}/fleet_telemetry_config")
    resp = config.get("response") or config
    cfg = resp.get("config") if isinstance(resp, dict) else None
    print(
        "synced=",
        resp.get("synced"),
        "key_paired=",
        resp.get("key_paired"),
        "limit_reached=",
        resp.get("limit_reached"),
        "config_host=",
        (cfg or {}).get("hostname"),
        "port=",
        (cfg or {}).get("port"),
        "http" in config and config,
    )
    errors = get(f"/api/1/vehicles/{vin}/fleet_telemetry_errors")
    payload = (errors.get("response") or errors).get("fleet_telemetry_errors", errors)
    print("errors=", json.dumps(payload)[:600])
    return 0


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""Query the local read-only telemetry API (latest, trips, charges, events, health).

Environment:
  TELEMETRY_API  default http://127.0.0.1:8787
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.parse
import urllib.request


def main() -> int:
    parser = argparse.ArgumentParser(description="Query the local read-only telemetry API")
    parser.add_argument(
        "command",
        choices=("latest", "trips", "charges", "events", "health", "stats"),
        help="API route to call",
    )
    parser.add_argument("--vin", default=os.environ.get("TESLA_VIN", ""), help="optional VIN filter")
    parser.add_argument("--signal", default="", help="events: signal name (e.g. Soc)")
    parser.add_argument("--limit", type=int, default=50)
    args = parser.parse_args()

    base = os.environ.get("TELEMETRY_API", "http://127.0.0.1:8787").rstrip("/")
    if args.command == "health":
        path = "/health"
    else:
        query = {"limit": str(args.limit)}
        if args.vin:
            query["vin"] = args.vin
        if args.command == "events" and args.signal:
            query["signal"] = args.signal
        path = f"/{args.command}?" + urllib.parse.urlencode(query)

    with urllib.request.urlopen(base + path, timeout=15) as response:
        body = response.read().decode("utf-8", "replace")
    try:
        print(json.dumps(json.loads(body), indent=2)[:8000])
    except json.JSONDecodeError:
        print(body[:8000])
    return 0


if __name__ == "__main__":
    sys.exit(main())

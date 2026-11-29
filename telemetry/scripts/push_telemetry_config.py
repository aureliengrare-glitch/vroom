#!/usr/bin/env python3
"""Push a signed fleet_telemetry_config through a local tesla-http-proxy.

Requires the official Vehicle Command proxy (https://github.com/tesla/vehicle-command)
listening locally. Configuration is read from environment variables and local files;
this script never prints tokens, keys or certificate bodies.

Environment:
  TESLA_VIN              (required) 17-character VIN
  TESLA_DOMAIN           (required) partner hostname, must match the TLS SAN
  TESLA_TELEMETRY_CA     (required) path to the Fleet Telemetry CA PEM
  TESLA_TOKENS_FILE      (required) JSON file with {"access_token": "..."}
  TESLA_HTTP_PROXY       default https://localhost:4443
  TESLA_PROXY_CA         optional PEM used to verify the proxy's TLS cert
  TESLA_TELEMETRY_PORT   default 8443
"""
from __future__ import annotations

import json
import os
import ssl
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path


def require(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        print(f"ERROR: set {name}", file=sys.stderr)
        sys.exit(2)
    return value


def build_fields() -> dict[str, dict]:
    def interval(seconds: int) -> dict:
        return {"interval_seconds": seconds}

    return {
        "Location": {"interval_seconds": 10, "minimum_delta": 20},
        "VehicleSpeed": interval(10),
        "Gear": interval(5),
        "Odometer": interval(60),
        "Soc": interval(30),
        "BatteryLevel": interval(60),
        "EstBatteryRange": interval(120),
        "ChargeState": interval(10),
        "DetailedChargeState": interval(10),
        "ACChargingPower": interval(60),
        "DCChargingPower": interval(30),
        "ACChargingEnergyIn": interval(60),
        "DCChargingEnergyIn": interval(60),
        "ChargeLimitSoc": interval(120),
        "TimeToFullCharge": interval(120),
        "FastChargerPresent": interval(30),
        "InsideTemp": interval(120),
        "OutsideTemp": interval(120),
        "Locked": interval(10),
        # Prompt Aware/Panic detection for Sentry event log & push alerts; only emits on change.
        "SentryMode": interval(10),
        "Version": interval(3600),
        # Navigation destination. Invalid (no destination) is reported as a null/invalid value;
        # the ingestor stores it as empty. Firmware notes:
        #   DestinationName, DestinationLocation, MinutesToArrival, MilesToArrival: 2024.26+
        #   ExpectedEnergyPercentAtTripArrival, RouteTrafficMinutesDelay: 2024.44.25 / 2024.45.25+
        # Not included: RouteLastUpdated (documented as broken), RouteLine (large polyline),
        # OriginLocation (trips already store start_lat/start_lon), MaxSpeedToReachDestinationMph.
        "DestinationName": interval(30),
        "DestinationLocation": interval(30),
        "MinutesToArrival": interval(30),
        "MilesToArrival": interval(30),
        "ExpectedEnergyPercentAtTripArrival": interval(60),
        "RouteTrafficMinutesDelay": interval(60),
        # --- Tires (firmware 2024.44.32+ for minimum_delta). Pressures are in bar; the soft/hard
        # warning fields carry a TireLocation message (one boolean per corner). ---
        "TpmsPressureFl": {"interval_seconds": 600, "minimum_delta": 0.05},
        "TpmsPressureFr": {"interval_seconds": 600, "minimum_delta": 0.05},
        "TpmsPressureRl": {"interval_seconds": 600, "minimum_delta": 0.05},
        "TpmsPressureRr": {"interval_seconds": 600, "minimum_delta": 0.05},
        "TpmsSoftWarnings": interval(600),
        "TpmsHardWarnings": interval(600),
        # --- Security. DoorState is a Doors message (DriverFront, DriverRear, PassengerFront,
        # PassengerRear, TrunkFront = frunk, TrunkRear = trunk); windows are WindowState enums
        # (Closed | PartiallyOpen | Opened). Note: PassengerFront/DriverRear are swapped on
        # firmware before 2024.44.32. ---
        "DoorState": interval(60),
        "FdWindow": interval(60),
        "FpWindow": interval(60),
        "RdWindow": interval(60),
        "RpWindow": interval(60),
        "ChargePortDoorOpen": interval(120),
        # --- Detailed charging. ChargerVoltage is noisy: minimum_delta 1 V. FastChargerType
        # (FastCharger enum: Supercharger, CHAdeMO, Combo = CCS, ...) and ChargingCableType
        # (CableType enum) are plain strings over MQTT. ---
        "ChargerVoltage": {"interval_seconds": 30, "minimum_delta": 1},
        "ChargeAmps": interval(30),
        "ChargerPhases": interval(120),
        "PackVoltage": {"interval_seconds": 30, "minimum_delta": 1},
        "PackCurrent": {"interval_seconds": 30, "minimum_delta": 0.5},
        "FastChargerType": interval(60),
        "ChargingCableType": interval(60),
        "EstimatedHoursToChargeTermination": interval(120),
        # --- Battery health. NominalFullPackEnergyKwh (field 263) requires firmware 2026.32+
        # per teslamotors/fleet-telemetry vehicle_data.proto (device client 1.3.0); may not be
        # reported by older vehicles/firmware (the UI shows an empty state when absent).
        # EnergyRemaining is kWh (minimum_delta 0.1 filters tiny noise while keeping parking/trip
        # drain accurate), RatedRange miles, ModuleTemp* thermistor °C. ---
        "NominalFullPackEnergyKwh": interval(3600),
        "EnergyRemaining": {"interval_seconds": 120, "minimum_delta": 0.1},
        "RatedRange": interval(120),
        "ModuleTempMin": interval(120),
        "ModuleTempMax": interval(120),
        "BatteryHeaterOn": interval(120),
        # --- Climate. HvacPower (Off | On | Precondition | OverheatProtect), ClimateKeeperMode
        # (Off | On = keep | Dog | Party = Camp), CabinOverheatProtectionMode, DefrostMode. ---
        "HvacPower": interval(60),
        "HvacACEnabled": interval(60),
        "ClimateKeeperMode": interval(60),
        "CabinOverheatProtectionMode": interval(120),
        "DefrostMode": interval(120),
        # --- Software updates. SoftwareUpdateAvailable (266) and SoftwareUpdateInProgress (267)
        # require firmware 2026.32+ per vehicle_data.proto (device client 1.3.0); remaining
        # SoftwareUpdate* fields (216-220) are 2024.44.25/2024.45.25+. UI degrades cleanly if absent. ---
        "SoftwareUpdateAvailable": interval(600),
        "SoftwareUpdateVersion": interval(3600),
        "SoftwareUpdateInProgress": interval(600),
        "SoftwareUpdateDownloadPercentComplete": {"interval_seconds": 120, "minimum_delta": 1},
        "SoftwareUpdateInstallationPercentComplete": {"interval_seconds": 120, "minimum_delta": 1},
        "SoftwareUpdateScheduledStartTime": interval(3600),
        "SoftwareUpdateExpectedDurationMinutes": interval(3600),
        # Name given to the car in the Tesla app (shown in the dashboard header).
        "VehicleName": interval(3600),
        # --- Assisted driving (v0.4.0+, fields 258-259, firmware 2025.44.25.5+, HW4).
        # Counters only change while driving (at most ~1 signal/min per field while driving,
        # zero while parked). 60 s + 1 mi delta avoids stale end-of-trip values on short drives
        # (Tesla rejects minimum_delta < 1 for these two fields with HTTP 400);
        # the UI hides the feature completely if the vehicle never streams these fields. ---
        "MilesSinceReset": {"interval_seconds": 60, "minimum_delta": 1},
        "SelfDrivingMilesSinceReset": {"interval_seconds": 60, "minimum_delta": 1},
    }


# Fields for which Tesla's fleet_telemetry_config endpoint requires an explicit minimum_delta >= 1
# (otherwise it answers HTTP 400, e.g. "SelfDrivingMilesSinceReset requires minimum delta be
# explicitly set and >= 1").
MIN_DELTA_AT_LEAST_ONE = ("MilesSinceReset", "SelfDrivingMilesSinceReset")


def validate_fields(fields: dict[str, dict]) -> list[str]:
    """Return a list of human-readable problems Tesla would reject; empty when valid."""
    problems: list[str] = []
    for name in MIN_DELTA_AT_LEAST_ONE:
        spec = fields.get(name)
        if spec is None:
            continue
        delta = spec.get("minimum_delta")
        if not isinstance(delta, (int, float)) or delta < 1:
            problems.append(f"{name} requires minimum_delta explicitly set and >= 1 (got {delta!r})")
    return problems


def main() -> int:
    vin = require("TESLA_VIN")
    if len(vin) != 17:
        print("ERROR: TESLA_VIN must be 17 characters", file=sys.stderr)
        return 2
    domain = require("TESLA_DOMAIN")
    ca_path = Path(require("TESLA_TELEMETRY_CA"))
    tokens_path = Path(require("TESLA_TOKENS_FILE"))
    proxy = os.environ.get("TESLA_HTTP_PROXY", "https://localhost:4443").rstrip("/")
    port = int(os.environ.get("TESLA_TELEMETRY_PORT", "8443"))
    exp_days = int(os.environ.get("TESLA_TELEMETRY_EXP_DAYS", "364"))

    ca = ca_path.read_text().strip() + "\n"
    access = json.loads(tokens_path.read_text())["access_token"]

    fields = build_fields()
    problems = validate_fields(fields)
    if problems:
        for problem in problems:
            print(f"ERROR: {problem}", file=sys.stderr)
        return 2
    payload = {
        "vins": [vin],
        "config": {
            "hostname": domain,
            "port": port,
            "ca": ca,
            "fields": fields,
            # Alerts are not fields: the vehicle streams them as the separate `alerts` record type
            # (dispatched to MQTT by the server config). Only these audiences are streamed.
            "alert_types": ["customer", "service"],
            "exp": int(time.time()) + exp_days * 86400,
        },
    }

    ctx = ssl.create_default_context()
    proxy_ca = os.environ.get("TESLA_PROXY_CA", "").strip()
    if proxy_ca:
        ctx.load_verify_locations(proxy_ca)
    else:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE

    req = urllib.request.Request(
        f"{proxy}/api/1/vehicles/fleet_telemetry_config",
        data=json.dumps(payload).encode(),
        method="POST",
        headers={"Authorization": "Bearer " + access, "Content-Type": "application/json"},
    )
    print(f"hostname={domain} port={port} fields={len(fields)}")
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=60) as response:
            body = response.read().decode("utf-8", "replace")[:2000]
            print("http", response.status)
            print(body)
            return 0
    except urllib.error.HTTPError as exc:
        print("http", exc.code)
        print(exc.read().decode("utf-8", "replace")[:2000])
        return 1


if __name__ == "__main__":
    sys.exit(main())

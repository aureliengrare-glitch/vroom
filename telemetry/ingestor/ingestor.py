#!/usr/bin/env python3
"""Fleet Telemetry MQTT → SQLite ingestor and private read-only HTTP API."""

from __future__ import annotations

import json
import logging
import os
import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import paho.mqtt.client as mqtt

LOG = logging.getLogger("ingestor")

MQTT_HOST = os.environ.get("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.environ.get("MQTT_PORT", "1883"))
MQTT_TOPIC_BASE = os.environ.get("MQTT_TOPIC_BASE", "telemetry").rstrip("/")
SQLITE_PATH = os.environ.get("SQLITE_PATH", "/data/vehicle.db")
API_HOST = os.environ.get("API_HOST", "0.0.0.0")
API_PORT = int(os.environ.get("API_PORT", "8787"))
EXPECTED_VIN = os.environ.get("EXPECTED_VIN", "5YJ3E1EA7KF000001")

# End a trip after this many seconds of speed <= STOP_SPEED_MPH (and/or Park).
TRIP_IDLE_SECONDS = 180
STOP_SPEED_MPH = 0.8
MILES_TO_KM = 1.609344

CHARGING_STATES = {
    "charging",
    "starting",
    "chargestatecharging",
    "chargestatestarting",
    "detailedchargestatecharging",
    "detailedchargestatestarting",
}
ENDED_CHARGE_STATES = {
    "complete",
    "stopped",
    "disconnected",
    "nopower",
    "chargestatecomplete",
    "chargestatestopped",
    "chargestatedisconnected",
    "chargestatenopower",
    "detailedchargestatecomplete",
    "detailedchargestatestopped",
    "detailedchargestatedisconnected",
    "detailedchargestatenopower",
}
DRIVE_GEARS = {"d", "r", "n", "drive", "reverse", "neutral", "shiftdrive", "shiftreverse", "shiftneutral"}
PARK_GEARS = {"p", "park", "shiftpark", "shiftrangepark"}

# Location-like signals are stored in value_text as compact JSON {"latitude":..,"longitude":..}.
LOCATION_SIGNALS = {"Location", "DestinationLocation"}
# Navigation destination signals. Tesla reports them invalid while no destination is set.
NAV_SIGNALS = {
    "DestinationName",
    "DestinationLocation",
    "MinutesToArrival",
    "MilesToArrival",
    "ExpectedEnergyPercentAtTripArrival",
    "RouteTrafficMinutesDelay",
}

# Columns added after the first schema. Each is nullable, so rows that predate it stay valid.
COLUMN_MIGRATIONS = (
    ("trips", "dest_name", "TEXT"),
    ("trips", "dest_lat", "REAL"),
    ("trips", "dest_lon", "REAL"),
)

_db_lock = threading.Lock()
_db: sqlite3.Connection | None = None


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(ts: datetime | None = None) -> str:
    t = ts or utcnow()
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def parse_ts(value: Any, fallback: datetime | None = None) -> datetime:
    if value is None:
        return fallback or utcnow()
    if isinstance(value, (int, float)):
        # ns, us, or seconds
        n = float(value)
        if n > 1e14:
            n /= 1e9
        elif n > 1e11:
            n /= 1e3
        return datetime.fromtimestamp(n, tz=timezone.utc)
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return fallback or utcnow()
        try:
            if s.endswith("Z"):
                s = s[:-1] + "+00:00"
            return datetime.fromisoformat(s)
        except ValueError:
            pass
        try:
            return parse_ts(float(s), fallback)
        except ValueError:
            return fallback or utcnow()
    if isinstance(value, dict):
        for k in ("seconds", "Seconds"):
            if k in value:
                nanos = value.get("nanos") or value.get("Nanos") or 0
                return datetime.fromtimestamp(int(value[k]) + int(nanos) / 1e9, tz=timezone.utc)
    return fallback or utcnow()


def to_float(value: Any) -> float | None:
    if value is None or value is False:
        return None
    if isinstance(value, bool):
        return float(int(value))
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value.strip())
        except ValueError:
            return None
    if isinstance(value, dict):
        for k in (
            "stringValue",
            "string_value",
            "doubleValue",
            "double_value",
            "floatValue",
            "float_value",
            "intValue",
            "int_value",
            "longValue",
            "long_value",
            "uintValue",
            "value",
        ):
            if k in value:
                return to_float(value[k])
    return None


def to_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, dict):
        for k in ("stringValue", "string_value"):
            if isinstance(value.get(k), str):
                return value[k]
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return str(value)


def is_invalid(value: Any) -> bool:
    """True when a decoded Tesla Value carries the `invalid` oneof member instead of a typed value.

    Decoded payloads arrive as {"invalid": true}, or still wrapped as {"value": {"invalid": true}}.
    The oneof being set to `invalid` at all means "no value", whatever the bool says.
    """
    if not isinstance(value, dict):
        return False
    if "invalid" in value or "Invalid" in value:
        return True
    return any(isinstance(value.get(k), dict) and is_invalid(value[k]) for k in ("value", "Value"))


def miles_to_km(miles: float | None) -> float | None:
    if miles is None:
        return None
    return miles * MILES_TO_KM


def normalize_state(value: Any) -> str:
    text = to_text(value).strip()
    return re.sub(r"[^a-z0-9]", "", text.lower())


def extract_location(value: Any) -> tuple[float | None, float | None]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except json.JSONDecodeError:
            return None, None
    if not isinstance(value, dict):
        return None, None
    # Common Tesla decoded shapes
    candidates = [value]
    for k in ("locationValue", "location_value", "value", "Location"):
        if isinstance(value.get(k), dict):
            candidates.append(value[k])
    for obj in candidates:
        lat = obj.get("latitude", obj.get("Latitude", obj.get("lat")))
        lon = obj.get("longitude", obj.get("Longitude", obj.get("lon", obj.get("lng"))))
        lat_f, lon_f = to_float(lat), to_float(lon)
        if lat_f is not None and lon_f is not None:
            return lat_f, lon_f
    return None, None


def unwrap_payload(payload: Any) -> Any:
    """MQTT metric payloads may be JSON, or JSON-encoded twice."""
    if isinstance(payload, (bytes, bytearray)):
        try:
            payload = payload.decode("utf-8")
        except UnicodeDecodeError:
            return payload
    if isinstance(payload, str):
        s = payload.strip()
        if not s:
            return ""
        try:
            payload = json.loads(s)
        except json.JSONDecodeError:
            return s
    # One more unwrap if the field itself is a JSON string
    if isinstance(payload, str):
        s = payload.strip()
        if s.startswith("{") or s.startswith("[") or s[:1].isdigit() or s[:1] == "-":
            try:
                return json.loads(s)
            except json.JSONDecodeError:
                return s
    if isinstance(payload, dict):
        # tesla decoded datum wrappers
        for k in ("value", "Value", "datum", "data"):
            if k in payload and len(payload) <= 4:
                # Don't unwrap Location-like objects
                if any(x in payload for x in ("latitude", "longitude", "Latitude", "Longitude")):
                    break
                return unwrap_payload(payload[k])
    return payload


def connect_db() -> sqlite3.Connection:
    Path(SQLITE_PATH).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(SQLITE_PATH, check_same_thread=False, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS telemetry_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts TEXT NOT NULL,
            vin TEXT NOT NULL,
            signal_name TEXT NOT NULL,
            value_text TEXT,
            value_num REAL,
            raw_json TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_events_vin_ts ON telemetry_events (vin, ts);
        CREATE INDEX IF NOT EXISTS idx_events_vin_signal_ts ON telemetry_events (vin, signal_name, ts);

        CREATE TABLE IF NOT EXISTS trips (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            vin TEXT NOT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT,
            start_lat REAL,
            start_lon REAL,
            end_lat REAL,
            end_lon REAL,
            start_odometer_km REAL,
            end_odometer_km REAL,
            distance_km REAL,
            start_soc REAL,
            end_soc REAL,
            max_speed_kmh REAL,
            dest_name TEXT,
            dest_lat REAL,
            dest_lon REAL,
            status TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_trips_vin_started ON trips (vin, started_at);

        CREATE TABLE IF NOT EXISTS charges (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            vin TEXT NOT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT,
            start_soc REAL,
            end_soc REAL,
            energy_added_kwh REAL,
            max_power_kw REAL,
            charger_type TEXT,
            lat REAL,
            lon REAL,
            status TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_charges_vin_started ON charges (vin, started_at);

        CREATE TABLE IF NOT EXISTS vehicle_latest (
            vin TEXT NOT NULL,
            signal_name TEXT NOT NULL,
            value_text TEXT,
            value_num REAL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (vin, signal_name)
        );
        """
    )
    migrate_schema(conn)
    return conn


def migrate_schema(conn: sqlite3.Connection) -> None:
    """Add columns that a database created by an older ingestor lacks. Additive and idempotent:
    existing rows are kept and the new columns stay NULL on them."""
    for table, column, decl in COLUMN_MIGRATIONS:
        existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
        if column not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")


def db() -> sqlite3.Connection:
    global _db
    if _db is None:
        raise RuntimeError("database not initialized")
    return _db


def latest_num(vin: str, *names: str) -> float | None:
    q = ",".join("?" * len(names))
    row = db().execute(
        f"SELECT value_num FROM vehicle_latest WHERE vin=? AND signal_name IN ({q}) "
        "AND value_num IS NOT NULL ORDER BY updated_at DESC LIMIT 1",
        (vin, *names),
    ).fetchone()
    return float(row["value_num"]) if row else None


def latest_text(vin: str, *names: str) -> str | None:
    q = ",".join("?" * len(names))
    row = db().execute(
        f"SELECT value_text FROM vehicle_latest WHERE vin=? AND signal_name IN ({q}) "
        "AND value_text IS NOT NULL AND value_text != '' ORDER BY updated_at DESC LIMIT 1",
        (vin, *names),
    ).fetchone()
    return str(row["value_text"]) if row else None


def latest_location(vin: str) -> tuple[float | None, float | None]:
    row = db().execute(
        "SELECT value_text FROM vehicle_latest WHERE vin=? AND signal_name='Location'",
        (vin,),
    ).fetchone()
    if not row:
        return None, None
    return extract_location(row["value_text"])


def open_trip(vin: str) -> sqlite3.Row | None:
    return db().execute(
        "SELECT * FROM trips WHERE vin=? AND status='open' ORDER BY id DESC LIMIT 1",
        (vin,),
    ).fetchone()


def open_charge(vin: str) -> sqlite3.Row | None:
    return db().execute(
        "SELECT * FROM charges WHERE vin=? AND status='open' ORDER BY id DESC LIMIT 1",
        (vin,),
    ).fetchone()


def start_trip(vin: str, ts: datetime) -> None:
    if open_trip(vin):
        return
    lat, lon = latest_location(vin)
    odo = miles_to_km(latest_num(vin, "Odometer"))
    soc = latest_num(vin, "Soc", "BatteryLevel")
    db().execute(
        """
        INSERT INTO trips (
            vin, started_at, start_lat, start_lon, start_odometer_km, start_soc,
            max_speed_kmh, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open')
        """,
        (vin, iso(ts), lat, lon, odo, soc, 0.0),
    )
    LOG.info("trip started vin=%s at=%s", vin, iso(ts))


def finish_trip(vin: str, ts: datetime) -> None:
    trip = open_trip(vin)
    if not trip:
        return
    lat, lon = latest_location(vin)
    odo = miles_to_km(latest_num(vin, "Odometer"))
    soc = latest_num(vin, "Soc", "BatteryLevel")
    start_odo = trip["start_odometer_km"]
    distance = None
    if odo is not None and start_odo is not None and odo >= start_odo:
        distance = round(odo - start_odo, 3)
    db().execute(
        """
        UPDATE trips SET ended_at=?, end_lat=?, end_lon=?, end_odometer_km=?,
            distance_km=?, end_soc=?, status='closed'
        WHERE id=?
        """,
        (iso(ts), lat, lon, odo, distance, soc, trip["id"]),
    )
    LOG.info("trip ended vin=%s id=%s distance_km=%s", vin, trip["id"], distance)


def maybe_start_or_extend_trip(vin: str, ts: datetime, speed_mph: float | None, gear: str | None) -> None:
    moving = (speed_mph is not None and speed_mph > STOP_SPEED_MPH) or (
        gear is not None and normalize_state(gear) in DRIVE_GEARS
    )
    parked = gear is not None and normalize_state(gear) in PARK_GEARS
    stopped = speed_mph is not None and speed_mph <= STOP_SPEED_MPH
    if moving:
        start_trip(vin, ts)
        db().execute(
            "UPDATE vehicle_latest SET value_text=?, value_num=?, updated_at=? "
            "WHERE vin=? AND signal_name=?",
            (iso(ts), time.time(), iso(ts), vin, "_trip_last_motion"),
        )
        # Use upsert helper path
        upsert_latest(vin, "_trip_last_motion", iso(ts), time.time(), ts)
        return
    trip = open_trip(vin)
    if not trip:
        return
    if parked or stopped:
        last = db().execute(
            "SELECT value_num FROM vehicle_latest WHERE vin=? AND signal_name='_trip_last_motion'",
            (vin,),
        ).fetchone()
        last_ts = float(last["value_num"]) if last and last["value_num"] is not None else time.mktime(
            datetime.fromisoformat(trip["started_at"].replace("Z", "+00:00")).timetuple()
        )
        if parked or (time.time() - last_ts) >= TRIP_IDLE_SECONDS:
            finish_trip(vin, ts)


def update_trip_metrics(vin: str, speed_mph: float | None) -> None:
    trip = open_trip(vin)
    if not trip or speed_mph is None:
        return
    kmh = miles_to_km(speed_mph)
    if kmh is None:
        return
    current = trip["max_speed_kmh"] or 0.0
    if kmh > current:
        db().execute("UPDATE trips SET max_speed_kmh=? WHERE id=?", (round(kmh, 2), trip["id"]))


def update_trip_destination(vin: str, signal: str, text: str) -> None:
    """Keep the last valid destination seen while a trip is open on that trip (dest_* only).

    Invalid or empty values, i.e. navigation cleared, are stored as empty text and skipped here,
    so the trip keeps the last destination that was actually set.
    """
    trip = open_trip(vin)
    if not trip:
        return
    if signal == "DestinationName":
        if text:
            db().execute("UPDATE trips SET dest_name=? WHERE id=?", (text, trip["id"]))
    elif signal == "DestinationLocation":
        lat, lon = extract_location(text)
        if lat is not None and lon is not None:
            db().execute("UPDATE trips SET dest_lat=?, dest_lon=? WHERE id=?", (lat, lon, trip["id"]))


def start_charge(vin: str, ts: datetime) -> None:
    if open_charge(vin):
        return
    lat, lon = latest_location(vin)
    soc = latest_num(vin, "Soc", "BatteryLevel")
    db().execute(
        """
        INSERT INTO charges (
            vin, started_at, start_soc, energy_added_kwh, max_power_kw, charger_type,
            lat, lon, status
        ) VALUES (?, ?, ?, 0, 0, NULL, ?, ?, 'open')
        """,
        (vin, iso(ts), soc, lat, lon),
    )
    LOG.info("charge started vin=%s at=%s", vin, iso(ts))


def finish_charge(vin: str, ts: datetime) -> None:
    charge = open_charge(vin)
    if not charge:
        return
    soc = latest_num(vin, "Soc", "BatteryLevel")
    db().execute(
        "UPDATE charges SET ended_at=?, end_soc=?, status='closed' WHERE id=?",
        (iso(ts), soc, charge["id"]),
    )
    LOG.info("charge ended vin=%s id=%s energy=%s", vin, charge["id"], charge["energy_added_kwh"])


def update_charge_metrics(vin: str, signal: str, number: float | None) -> None:
    charge = open_charge(vin)
    if not charge or number is None:
        return
    if signal in {"ACChargingPower", "DCChargingPower"}:
        current = charge["max_power_kw"] or 0.0
        if number > current:
            charger_type = "dc" if signal == "DCChargingPower" and number > 0 else (charge["charger_type"] or "ac")
            if signal == "DCChargingPower" and number > 1:
                charger_type = "dc"
            elif signal == "ACChargingPower" and number > 0 and charger_type != "dc":
                charger_type = "ac"
            db().execute(
                "UPDATE charges SET max_power_kw=?, charger_type=? WHERE id=?",
                (round(number, 3), charger_type, charge["id"]),
            )
    if signal in {"ACChargingEnergyIn", "DCChargingEnergyIn"}:
        current = charge["energy_added_kwh"] or 0.0
        if number > current:
            charger_type = "dc" if signal.startswith("DC") else (charge["charger_type"] or "ac")
            db().execute(
                "UPDATE charges SET energy_added_kwh=?, charger_type=? WHERE id=?",
                (round(number, 4), charger_type, charge["id"]),
            )
    if signal == "FastChargerPresent":
        if number:
            db().execute("UPDATE charges SET charger_type='dc' WHERE id=?", (charge["id"],))


def upsert_latest(vin: str, signal: str, text: str, number: float | None, ts: datetime) -> None:
    db().execute(
        """
        INSERT INTO vehicle_latest (vin, signal_name, value_text, value_num, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(vin, signal_name) DO UPDATE SET
            value_text=excluded.value_text,
            value_num=excluded.value_num,
            updated_at=excluded.updated_at
        """,
        (vin, signal, text, number, iso(ts)),
    )


def store_event(vin: str, signal: str, value: Any, ts: datetime, raw: Any) -> None:
    # An invalid Value (or an empty one) is stored as "no value": empty text, NULL number. That
    # clears vehicle_latest, so the Live view never keeps showing a stale reading.
    invalid = is_invalid(value)
    number = None if invalid else to_float(value)
    if signal in LOCATION_SIGNALS:
        lat, lon = extract_location(value)
        if lat is not None:
            text = json.dumps({"latitude": lat, "longitude": lon}, separators=(",", ":"))
        else:
            text = "" if invalid else to_text(value)
    else:
        text = "" if invalid else to_text(value)
        if signal == "DestinationName":
            text = text.strip()
    raw_json = json.dumps(raw, ensure_ascii=False, default=str) if raw is not None else None
    db().execute(
        """
        INSERT INTO telemetry_events (ts, vin, signal_name, value_text, value_num, raw_json)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (iso(ts), vin, signal, text, number, raw_json),
    )
    upsert_latest(vin, signal, text, number, ts)

    if signal in NAV_SIGNALS:
        update_trip_destination(vin, signal, text)

    gear = text if signal == "Gear" else None
    speed = number if signal == "VehicleSpeed" else None
    if signal in {"Gear", "VehicleSpeed"}:
        maybe_start_or_extend_trip(vin, ts, speed if signal == "VehicleSpeed" else latest_num(vin, "VehicleSpeed"), gear)
        if signal == "VehicleSpeed":
            update_trip_metrics(vin, number)

    if signal in {"ChargeState", "DetailedChargeState"}:
        state = normalize_state(value)
        if state in CHARGING_STATES:
            start_charge(vin, ts)
        elif state in ENDED_CHARGE_STATES:
            finish_charge(vin, ts)

    if signal in {"ACChargingPower", "DCChargingPower", "ACChargingEnergyIn", "DCChargingEnergyIn", "FastChargerPresent"}:
        if number is not None and signal.endswith("Power") and number > 1 and not open_charge(vin):
            start_charge(vin, ts)
        update_charge_metrics(vin, signal, number)


def handle_connectivity(vin: str, payload: Any, ts: datetime) -> None:
    store_event(vin, "connectivity", payload, ts, payload)


def handle_alert_or_error(vin: str, kind: str, name: str, payload: Any, ts: datetime) -> None:
    store_event(vin, f"{kind}:{name}", payload, ts, payload)


def on_message(_client: mqtt.Client, _userdata: Any, msg: mqtt.MQTTMessage) -> None:
    topic = msg.topic or ""
    parts = topic.split("/")
    # telemetry/{vin}/v/{field}
    # telemetry/{vin}/connectivity
    # telemetry/{vin}/alerts/{name}/current|history
    # telemetry/{vin}/errors/{name}
    if len(parts) < 3 or parts[0] != MQTT_TOPIC_BASE:
        LOG.debug("ignore topic %s", topic)
        return
    vin = parts[1]
    if EXPECTED_VIN and vin != EXPECTED_VIN and not vin.startswith("UNSET"):
        # Still store unexpected VINs, but log.
        LOG.warning("unexpected vin on topic %s", topic)
    try:
        payload = unwrap_payload(msg.payload)
    except Exception:
        LOG.exception("payload decode failed topic=%s", topic)
        return

    ts = utcnow()
    if isinstance(payload, dict):
        for key in ("CreatedAt", "created_at", "timestamp", "Timestamp", "StartedAt"):
            if key in payload:
                ts = parse_ts(payload[key], ts)
                break

    try:
        with _db_lock:
            if parts[2] == "v" and len(parts) >= 4:
                field = "/".join(parts[3:])
                store_event(vin, field, payload, ts, payload)
            elif parts[2] == "connectivity":
                handle_connectivity(vin, payload, ts)
            elif parts[2] == "alerts" and len(parts) >= 4:
                handle_alert_or_error(vin, "alert", parts[3], payload, ts)
            elif parts[2] == "errors" and len(parts) >= 4:
                handle_alert_or_error(vin, "error", parts[3], payload, ts)
            else:
                store_event(vin, topic, payload, ts, payload)
    except Exception:
        LOG.exception("failed to ingest topic=%s", topic)


def on_connect(client: mqtt.Client, _userdata: Any, _flags: Any, reason_code: Any, _properties: Any = None) -> None:
    rc = reason_code
    if hasattr(reason_code, "value"):
        rc = reason_code.value
    LOG.info("mqtt connected rc=%s, subscribing %s/#", rc, MQTT_TOPIC_BASE)
    client.subscribe(f"{MQTT_TOPIC_BASE}/#", qos=1)


def start_mqtt() -> mqtt.Client:
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="tesla-ingestor", protocol=mqtt.MQTTv311)
    client.on_connect = on_connect
    client.on_message = on_message
    client.reconnect_delay_set(min_delay=1, max_delay=30)

    def _loop() -> None:
        while True:
            try:
                LOG.info("connecting mqtt %s:%s", MQTT_HOST, MQTT_PORT)
                client.connect(MQTT_HOST, MQTT_PORT, keepalive=30)
                client.loop_forever()
            except Exception:
                LOG.exception("mqtt loop crashed; retrying")
                time.sleep(2)

    threading.Thread(target=_loop, name="mqtt", daemon=True).start()
    return client


def row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {k: row[k] for k in row.keys()}


class ApiHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args: Any) -> None:
        LOG.info("api " + fmt, *args)

    def _send(self, code: int, body: Any) -> None:
        data = json.dumps(body, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _params(self) -> dict[str, list[str]]:
        return parse_qs(urlparse(self.path).query)

    def _vin(self, params: dict[str, list[str]]) -> str:
        return (params.get("vin") or [EXPECTED_VIN])[0]

    def _limit(self, params: dict[str, list[str]], default: int = 50, max_n: int = 1000) -> int:
        try:
            n = int((params.get("limit") or [str(default)])[0])
        except ValueError:
            n = default
        return max(1, min(n, max_n))

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        params = self._params()
        vin = self._vin(params)
        limit = self._limit(params)
        try:
            with _db_lock:
                if path == "/health":
                    ev = db().execute("SELECT COUNT(*) AS n FROM telemetry_events").fetchone()["n"]
                    trips = db().execute("SELECT COUNT(*) AS n FROM trips").fetchone()["n"]
                    charges = db().execute("SELECT COUNT(*) AS n FROM charges").fetchone()["n"]
                    latest_ts = db().execute("SELECT MAX(ts) AS ts FROM telemetry_events").fetchone()["ts"]
                    return self._send(
                        200,
                        {
                            "ok": True,
                            "sqlite": SQLITE_PATH,
                            "events": ev,
                            "trips": trips,
                            "charges": charges,
                            "latest_event_ts": latest_ts,
                            "expected_vin": EXPECTED_VIN,
                        },
                    )
                if path == "/trips":
                    rows = db().execute(
                        "SELECT * FROM trips WHERE vin=? ORDER BY started_at DESC LIMIT ?",
                        (vin, limit),
                    ).fetchall()
                    return self._send(200, {"vin": vin, "trips": [row_to_dict(r) for r in rows]})
                if path == "/charges":
                    rows = db().execute(
                        "SELECT * FROM charges WHERE vin=? ORDER BY started_at DESC LIMIT ?",
                        (vin, limit),
                    ).fetchall()
                    return self._send(200, {"vin": vin, "charges": [row_to_dict(r) for r in rows]})
                if path == "/latest":
                    rows = db().execute(
                        "SELECT signal_name, value_text, value_num, updated_at FROM vehicle_latest "
                        "WHERE vin=? AND signal_name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY signal_name",
                        (vin,),
                    ).fetchall()
                    return self._send(200, {"vin": vin, "latest": [row_to_dict(r) for r in rows]})
                if path == "/events":
                    signal = (params.get("signal") or [None])[0]
                    if signal:
                        rows = db().execute(
                            "SELECT ts, vin, signal_name, value_text, value_num FROM telemetry_events "
                            "WHERE vin=? AND signal_name=? ORDER BY ts DESC LIMIT ?",
                            (vin, signal, limit),
                        ).fetchall()
                    else:
                        rows = db().execute(
                            "SELECT ts, vin, signal_name, value_text, value_num FROM telemetry_events "
                            "WHERE vin=? ORDER BY ts DESC LIMIT ?",
                            (vin, limit),
                        ).fetchall()
                    return self._send(200, {"vin": vin, "events": [row_to_dict(r) for r in rows]})
                if path == "/stats":
                    return self._send(
                        200,
                        {
                            "vin": vin,
                            "events": db().execute(
                                "SELECT COUNT(*) AS n FROM telemetry_events WHERE vin=?", (vin,)
                            ).fetchone()["n"],
                            "open_trips": db().execute(
                                "SELECT COUNT(*) AS n FROM trips WHERE vin=? AND status='open'", (vin,)
                            ).fetchone()["n"],
                            "open_charges": db().execute(
                                "SELECT COUNT(*) AS n FROM charges WHERE vin=? AND status='open'", (vin,)
                            ).fetchone()["n"],
                        },
                    )
        except Exception as exc:
            LOG.exception("api error")
            return self._send(500, {"ok": False, "error": str(exc)})
        return self._send(404, {"ok": False, "error": "not found"})


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    global _db
    _db = connect_db()
    start_mqtt()
    server = ThreadingHTTPServer((API_HOST, API_PORT), ApiHandler)
    LOG.info("API listening on %s:%s, sqlite=%s", API_HOST, API_PORT, SQLITE_PATH)
    server.serve_forever()


if __name__ == "__main__":
    main()

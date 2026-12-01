"""Unit tests for ingestor.py: a temporary SQLite file, direct calls, no MQTT connection.

Run from the repository root (needs paho-mqtt, see requirements.txt):
  python3 -m unittest discover -s telemetry/ingestor -v
"""

from __future__ import annotations

import io
import json
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timedelta, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any

import ingestor

VIN = "5YJ3E1EA7KF000001"
TS = datetime(2025, 1, 15, 8, 0, tzinfo=timezone.utc)
NAV_SIGNALS = (
    "DestinationName",
    "DestinationLocation",
    "MinutesToArrival",
    "MilesToArrival",
    "ExpectedEnergyPercentAtTripArrival",
    "RouteTrafficMinutesDelay",
)
# protojson form of a Tesla Value whose oneof is set to `invalid`
INVALID = {"invalid": True}
WORK = {"latitude": 39.4821, "longitude": -0.3461}
HOME = {"latitude": 39.4699, "longitude": -0.3763}

# trips table as created before the destination columns existed
LEGACY_TRIPS_DDL = """
CREATE TABLE trips (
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
    status TEXT NOT NULL
);
"""
# trips + charges as left by v0.2.0 (dest_* on trips, nothing else)
LEGACY_V020_DDL = (
    LEGACY_TRIPS_DDL
    + """
CREATE TABLE charges (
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
"""
)
MADRID_SOL = {"latitude": 40.4167, "longitude": -3.7033}


def minutes(n: int):
    from datetime import timedelta

    return TS + timedelta(minutes=n)


class FakeMessage:
    """Just enough of mqtt.MQTTMessage for on_message()."""

    def __init__(self, field: str, payload: bytes) -> None:
        self.topic = f"telemetry/{VIN}/v/{field}"
        self.payload = payload


class IngestorTest(unittest.TestCase):
    def setUp(self) -> None:
        self._saved = (ingestor.SQLITE_PATH, ingestor.EXPECTED_VIN, ingestor._db)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp_dir = Path(tmp.name)
        ingestor.SQLITE_PATH = str(self.tmp_dir / "vehicle.db")
        ingestor.EXPECTED_VIN = VIN
        ingestor._db = ingestor.connect_db()
        self.addCleanup(self._restore_module_state)

    def _restore_module_state(self) -> None:
        ingestor._db.close()
        ingestor.SQLITE_PATH, ingestor.EXPECTED_VIN, ingestor._db = self._saved

    def store(self, signal: str, value: Any) -> None:
        ingestor.store_event(VIN, signal, value, TS, value)

    def store_at(self, signal: str, value: Any, ts: datetime) -> None:
        ingestor.store_event(VIN, signal, value, ts, value)

    def publish(self, field: str, payload: bytes) -> None:
        ingestor.on_message(None, None, FakeMessage(field, payload))

    def publish_topic(self, topic: str, payload: bytes) -> None:
        msg = FakeMessage("", payload)
        msg.topic = f"telemetry/{VIN}/{topic}"
        ingestor.on_message(None, None, msg)

    def charge(self) -> sqlite3.Row:
        return ingestor.db().execute(
            "SELECT * FROM charges WHERE vin=? ORDER BY id DESC LIMIT 1", (VIN,)
        ).fetchone()

    def table_columns(self, table: str) -> list[str]:
        rows = ingestor.db().execute(f"PRAGMA table_info({table})").fetchall()
        return [row["name"] for row in rows]

    def latest(self, signal: str) -> sqlite3.Row:
        return ingestor.db().execute(
            "SELECT value_text, value_num FROM vehicle_latest WHERE vin=? AND signal_name=?",
            (VIN, signal),
        ).fetchone()

    def trip(self) -> sqlite3.Row:
        return ingestor.db().execute(
            "SELECT * FROM trips WHERE vin=? ORDER BY id DESC LIMIT 1", (VIN,)
        ).fetchone()

    def trip_columns(self) -> list[str]:
        rows = ingestor.db().execute("PRAGMA table_info(trips)").fetchall()
        return [row["name"] for row in rows]

    def serve(self) -> ThreadingHTTPServer:
        server = ThreadingHTTPServer(("127.0.0.1", 0), ingestor.ApiHandler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    @staticmethod
    def get(server: ThreadingHTTPServer, path: str) -> dict[str, Any]:
        url = f"http://127.0.0.1:{server.server_address[1]}{path}"
        with urllib.request.urlopen(url, timeout=5) as response:
            return json.loads(response.read())

    def assert_no_destination(self, trip: sqlite3.Row) -> None:
        self.assertIsNone(trip["dest_name"])
        self.assertIsNone(trip["dest_lat"])
        self.assertIsNone(trip["dest_lon"])

    def assert_latest_cleared(self, signal: str) -> None:
        row = self.latest(signal)
        self.assertEqual(row["value_text"], "", signal)
        self.assertIsNone(row["value_num"], signal)

    # Schema

    def test_connect_db_is_idempotent(self) -> None:
        columns = self.trip_columns()
        for name in ("dest_name", "dest_lat", "dest_lon"):
            self.assertIn(name, columns)

        ingestor._db.close()
        ingestor._db = ingestor.connect_db()
        self.assertEqual(self.trip_columns(), columns)

    def test_migration_adds_destination_columns_to_a_legacy_db_and_keeps_rows(self) -> None:
        legacy = self.tmp_dir / "legacy.db"
        conn = sqlite3.connect(legacy)
        conn.executescript(LEGACY_TRIPS_DDL)
        conn.execute(
            "INSERT INTO trips (vin, started_at, distance_km, max_speed_kmh, status) VALUES (?, ?, ?, ?, ?)",
            (VIN, "2025-01-01T10:00:00.000000Z", 12.5, 88, "closed"),
        )
        conn.commit()
        conn.close()

        ingestor.SQLITE_PATH = str(legacy)
        ingestor._db = ingestor.connect_db()

        row = self.trip()
        self.assertEqual(row["id"], 1)
        self.assertEqual(row["distance_km"], 12.5)
        self.assertEqual(row["max_speed_kmh"], 88)
        self.assertEqual(row["status"], "closed")
        self.assert_no_destination(row)

        columns = self.trip_columns()
        ingestor._db.close()
        ingestor._db = ingestor.connect_db()
        self.assertEqual(self.trip_columns(), columns)
        self.assert_no_destination(self.trip())

    def test_migration_adds_insight_columns_to_a_v020_db_and_keeps_rows(self) -> None:
        legacy = self.tmp_dir / "v020.db"
        conn = sqlite3.connect(legacy)
        conn.executescript(LEGACY_V020_DDL)
        conn.executescript(
            "ALTER TABLE trips ADD COLUMN dest_name TEXT; ALTER TABLE trips ADD COLUMN dest_lat REAL;"
            "ALTER TABLE trips ADD COLUMN dest_lon REAL;"
        )
        conn.execute(
            "INSERT INTO trips (vin, started_at, distance_km, max_speed_kmh, dest_name, status) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (VIN, "2025-01-01T10:00:00.000000Z", 12.5, 88, "Work", "closed"),
        )
        conn.execute(
            "INSERT INTO charges (vin, started_at, energy_added_kwh, charger_type, status) VALUES (?, ?, ?, ?, ?)",
            (VIN, "2025-01-02T10:00:00.000000Z", 20.0, "ac", "closed"),
        )
        conn.commit()
        conn.close()

        ingestor.SQLITE_PATH = str(legacy)
        ingestor._db = ingestor.connect_db()

        trip = self.trip()
        self.assertEqual((trip["distance_km"], trip["max_speed_kmh"], trip["dest_name"], trip["status"]), (12.5, 88, "Work", "closed"))
        self.assertIsNone(trip["energy_used_kwh"])
        self.assertIsNone(trip["avg_speed_kmh"])
        self.assertIsNone(trip["wh_per_km"])
        self.assertIsNone(trip["avg_outside_temp_c"])
        charge = self.charge()
        self.assertEqual((charge["energy_added_kwh"], charge["charger_type"], charge["status"]), (20.0, "ac", "closed"))
        self.assertIsNone(charge["charger_class"])
        self.assertIsNone(charge["avg_power_kw"])

        for table, expected in (
            ("trips", ("energy_used_kwh", "wh_per_km", "avg_speed_kmh", "avg_outside_temp_c")),
            ("charges", ("charger_class", "fast_charger_type", "avg_power_kw", "peak_voltage_v")),
        ):
            columns = self.table_columns(table)
            for name in expected:
                self.assertIn(name, columns)
        columns = (self.table_columns("trips"), self.table_columns("charges"))
        for table in ("alerts", "battery_days"):
            self.assertIn(table, {r["name"] for r in ingestor.db().execute("SELECT name FROM sqlite_master WHERE type='table'")})

        ingestor._db.close()
        ingestor._db = ingestor.connect_db()
        self.assertEqual((self.table_columns("trips"), self.table_columns("charges")), columns)
        self.assertEqual(self.trip()["dest_name"], "Work")
        self.assertEqual(self.charge()["energy_added_kwh"], 20.0)

    # Enum / unit decoding

    def test_enum_signals_are_stored_verbatim_so_the_dashboard_can_decode_them(self) -> None:
        doors = {"DriverFront": False, "DriverRear": False, "PassengerFront": False, "PassengerRear": False,
                 "TrunkFront": False, "TrunkRear": True}
        self.publish("DoorState", doors)
        self.publish("FdWindow", "WindowStatePartiallyOpen")
        self.publish("RdWindow", "WindowStateClosed")
        self.publish("SentryMode", "SentryModeStateArmed")
        self.publish("ClimateKeeperMode", "ClimateKeeperModeStateDog")
        self.publish("HvacPower", "HvacPowerStateOn")
        self.publish("CabinOverheatProtectionMode", "CabinOverheatProtectionModeStateFanOnly")
        self.publish("TpmsSoftWarnings", {"front_left": True})
        self.publish("TpmsHardWarnings", {})
        self.publish("ChargePortDoorOpen", False)
        self.publish("BatteryHeaterOn", True)

        self.assertEqual(json.loads(self.latest("DoorState")["value_text"]), doors)
        self.assertIsNone(self.latest("DoorState")["value_num"])
        self.assertEqual(self.latest("FdWindow")["value_text"], "WindowStatePartiallyOpen")
        self.assertEqual(self.latest("RdWindow")["value_text"], "WindowStateClosed")
        self.assertEqual(self.latest("SentryMode")["value_text"], "SentryModeStateArmed")
        self.assertEqual(self.latest("ClimateKeeperMode")["value_text"], "ClimateKeeperModeStateDog")
        self.assertEqual(self.latest("HvacPower")["value_text"], "HvacPowerStateOn")
        self.assertEqual(self.latest("CabinOverheatProtectionMode")["value_text"], "CabinOverheatProtectionModeStateFanOnly")
        self.assertEqual(json.loads(self.latest("TpmsSoftWarnings")["value_text"]), {"front_left": True})
        self.assertEqual(self.latest("TpmsHardWarnings")["value_text"], "{}")
        self.assertEqual(self.latest("ChargePortDoorOpen")["value_text"], "False")
        self.assertEqual(self.latest("BatteryHeaterOn")["value_num"], 1.0)
        for name in ("TpmsPressureFl", "TpmsPressureFr", "TpmsPressureRl", "TpmsPressureRr"):
            self.store(name, 2.7)
            self.assertEqual(self.latest(name)["value_num"], 2.7)

    def test_enum_prefixes_are_stripped_for_charger_details(self) -> None:
        self.assertEqual(ingestor.strip_enum_prefix("FastChargerSupercharger", "FastCharger", "CableType"), "Supercharger")
        self.assertEqual(ingestor.strip_enum_prefix("FastChargerCombo", "FastCharger", "CableType"), "Combo")
        self.assertEqual(ingestor.strip_enum_prefix("CableTypeIEC", "FastCharger", "CableType"), "IEC")
        self.assertEqual(ingestor.strip_enum_prefix("Other", "FastCharger", "CableType"), "Other")

    def test_vehicle_speed_mph_and_odometer_miles_are_converted_to_metric(self) -> None:
        self.store("Odometer", 1000.0)  # miles
        ingestor.start_trip(VIN, TS)
        self.assertEqual(self.trip()["start_odometer_km"], 1609.344)
        self.store("VehicleSpeed", 60)  # mph, per the Fleet Telemetry docs
        self.assertEqual(self.trip()["max_speed_kmh"], 96.56)
        self.store("VehicleSpeed", 45)
        self.assertEqual(self.trip()["max_speed_kmh"], 96.56)
        self.assertEqual(ingestor.miles_to_km(1), ingestor.MILES_TO_KM)

    # Charging sessions

    def test_charge_sessions_are_classified_and_summarised_at_close(self) -> None:
        # Supercharger session (inactive AC channel reporting 0 kW must not dilute avg_power_kw)
        self.store("DetailedChargeState", "DetailedChargeStateCharging")
        self.store("ACChargingPower", 0.0)
        self.store("DCChargingPower", 120.5)
        self.store_at("DCChargingPower", 150.2, minutes(5))
        self.store("DCChargingEnergyIn", 41.2)
        self.store("FastChargerPresent", "True")
        self.store("FastChargerType", "FastChargerSupercharger")
        self.store("ChargingCableType", "CableTypeIEC")
        self.store("ChargerPhases", 0)
        self.store("PackVoltage", 388.4)
        self.store("PackCurrent", 95.1)
        self.store_at("DetailedChargeState", "DetailedChargeStateComplete", minutes(20))
        sc = self.charge()
        self.assertEqual(sc["status"], "closed")
        self.assertEqual(sc["charger_class"], "supercharger")
        self.assertEqual(sc["charger_type"], "dc")
        self.assertEqual(sc["fast_charger_type"], "Supercharger")
        self.assertEqual(sc["cable_type"], "IEC")
        self.assertEqual(sc["max_power_kw"], 150.2)
        self.assertAlmostEqual(sc["avg_power_kw"], (120.5 + 150.2) / 2, places=3)
        self.assertEqual(sc["pack_voltage_v"], 388.4)
        self.assertEqual(sc["pack_current_a"], 95.1)
        self.assertEqual(sc["energy_added_kwh"], 41.2)

        # Other DC fast charger (CCS)
        self.store("DetailedChargeState", "DetailedChargeStateCharging")
        self.store("DCChargingPower", 90)
        self.store("FastChargerType", "FastChargerCombo")
        self.store("DetailedChargeState", "DetailedChargeStateStopped")
        self.assertEqual(self.charge()["charger_class"], "dc")
        self.assertEqual(self.charge()["fast_charger_type"], "Combo")

        # AC session at home
        self.store("Location", MADRID_SOL)
        self.store("Soc", 40)
        self.store("DetailedChargeState", "DetailedChargeStateCharging")
        self.store("ACChargingPower", 11.0)
        self.store_at("ACChargingPower", 7.4, minutes(30))
        self.store("ACChargingEnergyIn", 18.6)
        self.store("ChargerVoltage", 230.4)
        self.store_at("ChargerVoltage", 232.9, minutes(10))
        self.store("ChargeAmps", 16)
        self.store("ChargerPhases", 3)
        self.store_at("Soc", 58, minutes(120))
        self.store_at("DetailedChargeState", "DetailedChargeStateComplete", minutes(150))
        ac = self.charge()
        self.assertEqual(ac["charger_class"], "ac")
        self.assertEqual(ac["charger_type"], "ac")
        self.assertEqual(ac["max_power_kw"], 11.0)
        self.assertAlmostEqual(ac["avg_power_kw"], 9.2, places=3)
        self.assertEqual(ac["peak_voltage_v"], 232.9)
        self.assertEqual(ac["charge_amps"], 16)
        self.assertEqual(ac["phases"], 3)
        self.assertEqual((ac["start_soc"], ac["end_soc"]), (40, 58))
        self.assertEqual((ac["lat"], ac["lon"]), (40.4167, -3.7033))

        server = self.serve()
        charges = self.get(server, "/charges")["charges"]
        self.assertEqual([c["charger_class"] for c in charges], ["ac", "dc", "supercharger"])
        self.assertEqual(charges[2]["fast_charger_type"], "Supercharger")
        for hidden in ("power_sum", "power_count"):
            self.assertNotIn(hidden, charges[0])

    def test_open_charge_reports_progress_without_a_class(self) -> None:
        self.store("DetailedChargeState", "DetailedChargeStateCharging")
        self.store("ACChargingPower", 11)
        self.store("FastChargerType", "FastChargerSupercharger")
        ch = self.charge()
        self.assertEqual(ch["status"], "open")
        self.assertIsNone(ch["charger_class"])
        self.assertIsNone(ch["avg_power_kw"])
        server = self.serve()
        self.assertEqual(self.get(server, "/charges")["charges"][0]["status"], "open")

    # Trips

    def test_trip_enrichment_energy_speed_and_temperature(self) -> None:
        self.store("Odometer", 100.0)
        self.store("Soc", 80)
        self.store("EnergyRemaining", 50.0)
        self.store("NominalFullPackEnergyKwh", 75.0)
        self.store_at("Gear", "ShiftStateD", TS)  # the real enum name: starts a trip on its own
        self.assertEqual(self.trip()["status"], "open")
        self.store_at("VehicleSpeed", 50, minutes(5))
        self.store_at("VehicleSpeed", 70, minutes(10))
        self.store_at("OutsideTemp", 12.0, minutes(5))
        self.store_at("OutsideTemp", 14.0, minutes(15))
        self.store_at("Odometer", 105.0, minutes(30))  # +5 miles = 8.047 km
        self.store_at("Soc", 70, minutes(30))
        self.store_at("EnergyRemaining", 45.5, minutes(30))
        self.store_at("Gear", "ShiftStateP", minutes(30))  # Park closes the trip immediately
        trip = self.trip()
        self.assertEqual(trip["status"], "closed")
        self.assertAlmostEqual(trip["distance_km"], 8.047, places=3)
        self.assertEqual(trip["energy_used_kwh"], 4.5)
        self.assertEqual(trip["wh_per_km"], round(4.5 * 1000 / 8.047, 1))
        self.assertAlmostEqual(trip["avg_speed_kmh"], 8.047 / 0.5, places=2)
        self.assertEqual(trip["max_speed_kmh"], 112.65)
        self.assertEqual(trip["avg_outside_temp_c"], 13.0)

        server = self.serve()
        row = self.get(server, "/trips")["trips"][0]
        self.assertEqual(row["energy_used_kwh"], 4.5)
        self.assertEqual(row["avg_speed_kmh"], trip["avg_speed_kmh"])
        self.assertNotIn("outside_temp_sum", row)
        self.assertNotIn("outside_temp_count", row)

    def test_trip_energy_falls_back_to_soc_delta_times_nominal_pack(self) -> None:
        self.store("Soc", 90)
        self.store("NominalFullPackEnergyKwh", 75.0)
        self.store("Odometer", 200.0)
        ingestor.start_trip(VIN, TS)
        self.store_at("Soc", 82, minutes(30))
        self.store_at("Odometer", 203.0, minutes(30))  # 4.828 km
        ingestor.finish_trip(VIN, minutes(30))
        trip = self.trip()
        self.assertEqual(trip["energy_used_kwh"], 6.0)
        self.assertEqual(trip["wh_per_km"], round(6.0 * 1000 / 4.828, 1))

    def test_trip_energy_is_unknown_without_energy_remaining_or_pack_size(self) -> None:
        self.store("Soc", 90)
        self.store("Odometer", 200.0)
        ingestor.start_trip(VIN, TS)
        self.store_at("Soc", 85, minutes(30))
        self.store_at("Odometer", 202.0, minutes(30))
        ingestor.finish_trip(VIN, minutes(30))
        self.assertIsNone(self.trip()["energy_used_kwh"])
        self.assertIsNone(self.trip()["wh_per_km"])

    def test_trip_closes_after_idle_time_measured_on_event_time(self) -> None:
        self.store_at("VehicleSpeed", 30, TS)
        self.assertEqual(self.trip()["status"], "open")
        self.store_at("VehicleSpeed", 0, minutes(1))
        self.assertEqual(self.trip()["status"], "open")
        self.store_at("VehicleSpeed", 0, minutes(5))
        self.assertEqual(self.trip()["status"], "closed")
        # Reopening right after creates a new trip.
        self.store_at("VehicleSpeed", 30, minutes(6))
        rows = ingestor.db().execute("SELECT status FROM trips ORDER BY id").fetchall()
        self.assertEqual([r["status"] for r in rows], ["closed", "open"])

    # Alerts

    def test_alerts_are_ingested_from_current_and_history_topics(self) -> None:
        current = {
            "StartedAt": "2025-01-14T22:10:00Z",
            "Audiences": ["Customer"],
        }
        self.publish_topic("alerts/TirePressureLow/current", json.dumps(current).encode())
        rows = ingestor.db().execute("SELECT * FROM alerts").fetchall()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["name"], "TirePressureLow")
        self.assertEqual(json.loads(rows[0]["audiences"]), ["Customer"])
        self.assertIsNone(rows[0]["ended_at"])
        self.assertEqual(rows[0]["started_at"], "2025-01-14T22:10:00.000000Z")

        # Same alert republished: no duplicate.
        self.publish_topic("alerts/TirePressureLow/current", json.dumps(current).encode())
        self.assertEqual(ingestor.db().execute("SELECT COUNT(*) AS n FROM alerts").fetchone()["n"], 1)

        # History carries the ended state and older occurrences.
        history = [
            {"StartedAt": "2025-01-02T08:00:00Z", "EndedAt": "2025-01-02T09:00:00Z", "Audiences": ["Customer"]},
            {"StartedAt": "2025-01-14T22:10:00Z", "EndedAt": "2025-01-15T06:00:00Z", "Audiences": ["Customer"]},
        ]
        self.publish_topic("alerts/TirePressureLow/history", json.dumps(history).encode())
        self.publish_topic("alerts/ChargePortDoorOpen/current", b'{"StartedAt":"2025-01-15T07:00:00Z","Audiences":null}')
        rows = ingestor.db().execute("SELECT * FROM alerts ORDER BY started_at").fetchall()
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[1]["ended_at"], "2025-01-15T06:00:00.000000Z")
        self.assertIsNone(rows[2]["audiences"])

        # Malformed records are ignored.
        self.publish_topic("alerts/Broken/current", b'{"EndedAt":"2025-01-15T07:00:00Z"}')
        self.publish_topic("alerts/Broken/history", b'not json')
        self.assertEqual(ingestor.db().execute("SELECT COUNT(*) AS n FROM alerts").fetchone()["n"], 3)
        self.assertIsNone(self.latest("alert:Broken"))

        server = self.serve()
        alerts = self.get(server, "/alerts")["alerts"]
        self.assertEqual([a["status"] for a in alerts], ["active", "ended", "ended"])
        self.assertEqual(alerts[0]["name"], "ChargePortDoorOpen")
        self.assertIsNone(alerts[0]["audiences"])
        self.assertEqual(alerts[1]["name"], "TirePressureLow")
        self.assertEqual(alerts[1]["audiences"], ["Customer"])
        self.assertEqual(alerts[0]["ended_at"], None)

    # Battery health snapshots

    def test_battery_snapshot_keeps_the_highest_soc_sample_of_each_day(self) -> None:
        self.store("Soc", 40)
        self.store("RatedRange", 150.0)
        self.assertEqual(ingestor.db().execute("SELECT COUNT(*) AS n FROM battery_days").fetchone()["n"], 0)

        self.store("Soc", 80)
        self.store_at("Soc", 80, minutes(1))
        self.store("RatedRange", 200.0)  # miles -> 321.9 km at 80 % -> 402.3 km at 100 %
        self.store("EstBatteryRange", 190.0)
        self.store("EnergyRemaining", 48.5)
        self.store("ModuleTempMin", 18.5)
        self.store("ModuleTempMax", 21.0)
        self.store("BatteryHeaterOn", False)
        self.store("NominalFullPackEnergyKwh", 75.0)
        row = ingestor.db().execute("SELECT * FROM battery_days").fetchone()
        self.assertEqual(row["soc"], 80)
        self.assertEqual(row["range_at_100_km"], 402.3)
        self.assertEqual(row["rated_range_km"], 321.9)
        self.assertEqual(row["range_km"], 305.8)
        self.assertEqual(row["energy_remaining_kwh"], 48.5)
        self.assertEqual(row["nominal_full_pack_kwh"], 75.0)
        self.assertEqual((row["module_temp_min_c"], row["module_temp_max_c"]), (18.5, 21.0))
        self.assertEqual(row["battery_heater_on"], 0)

        # A lower sample the same day does not replace it; a higher one does.
        self.store_at("Soc", 70, minutes(2))
        self.assertEqual(ingestor.db().execute("SELECT soc FROM battery_days").fetchone()["soc"], 80)
        self.store_at("Soc", 90, minutes(3))
        row = ingestor.db().execute("SELECT soc, range_at_100_km FROM battery_days").fetchone()
        self.assertEqual(row["soc"], 90)
        self.assertEqual(row["range_at_100_km"], 357.6)

        # Next day: separate row.
        self.store_at("Soc", 85, minutes(60 * 26))
        self.assertEqual(ingestor.db().execute("SELECT COUNT(*) AS n FROM battery_days").fetchone()["n"], 2)

        server = self.serve()
        days = self.get(server, "/battery")["days"]
        self.assertEqual([d["soc"] for d in days], [85, 90])
        self.assertEqual(days[1]["range_at_100_km"], 357.6)

    # Invalid / empty values

    def test_is_invalid_recognises_the_invalid_oneof_in_decoded_shapes(self) -> None:
        invalid = [
            {"invalid": True},
            {"Invalid": True},
            {"invalid": False},
            {"value": {"invalid": True}},
            {"Value": {"Invalid": True}},
        ]
        for value in invalid:
            self.assertTrue(ingestor.is_invalid(value), value)
        valid = [None, "", "invalid", 0, 12.5, True, WORK, {"stringValue": "Work"}, {"value": "Work"}]
        for value in valid:
            self.assertFalse(ingestor.is_invalid(value), value)

    def test_invalid_datum_is_stored_as_no_value_for_any_signal(self) -> None:
        self.store("Gear", "ShiftStateD")
        self.store("Gear", INVALID)
        self.assert_latest_cleared("Gear")
        self.assertIsNone(ingestor.latest_text(VIN, "Gear"))

        self.store("Location", WORK)
        self.store("Location", INVALID)
        self.assert_latest_cleared("Location")
        self.assertEqual(ingestor.latest_location(VIN), (None, None))

    def test_invalid_values_are_not_attached_to_a_trip(self) -> None:
        ingestor.start_trip(VIN, TS)
        for value in (INVALID, None, ""):  # protojson `invalid`, MQTT `null`, empty text
            for signal in NAV_SIGNALS:
                self.store(signal, value)
            self.assert_no_destination(self.trip())
        for signal in NAV_SIGNALS:
            self.assert_latest_cleared(signal)

    def test_trip_keeps_the_last_valid_destination(self) -> None:
        ingestor.start_trip(VIN, TS)
        started_at = self.trip()["started_at"]

        self.store("DestinationName", "Work")
        self.store("DestinationLocation", WORK)
        self.store("MinutesToArrival", 42.5)
        trip = self.trip()
        self.assertEqual((trip["dest_name"], trip["dest_lat"], trip["dest_lon"]), ("Work", 39.4821, -0.3461))

        # Destination changed mid-trip: the new valid one wins.
        self.store("DestinationName", " Home ")
        self.store("DestinationLocation", HOME)
        trip = self.trip()
        self.assertEqual((trip["dest_name"], trip["dest_lat"], trip["dest_lon"]), ("Home", 39.4699, -0.3763))
        self.assertEqual(trip["started_at"], started_at)
        self.assertEqual(trip["status"], "open")

        # Navigation cleared: latest is emptied, the trip keeps the last valid destination.
        for signal in NAV_SIGNALS:
            self.store(signal, INVALID)
        trip = self.trip()
        self.assertEqual((trip["dest_name"], trip["dest_lat"], trip["dest_lon"]), ("Home", 39.4699, -0.3763))
        self.assertEqual(trip["status"], "open")

        # Once the trip is closed, later destinations are not attached to it.
        ingestor.finish_trip(VIN, TS)
        self.store("DestinationName", "Gym")
        trip = self.trip()
        self.assertEqual(trip["dest_name"], "Home")
        self.assertEqual(trip["status"], "closed")

    def test_destination_without_an_open_trip_is_not_stored_anywhere(self) -> None:
        self.store("DestinationName", "Work")
        self.store("DestinationLocation", WORK)
        self.assertEqual(self.latest("DestinationName")["value_text"], "Work")
        self.assertIsNone(self.trip())

    def test_latest_is_cleared_when_navigation_becomes_invalid(self) -> None:
        self.store("DestinationName", "Work")
        self.store("DestinationLocation", WORK)
        self.store("MinutesToArrival", 42.5)
        self.store("MilesToArrival", 21.4)
        self.store("ExpectedEnergyPercentAtTripArrival", 58)
        self.store("RouteTrafficMinutesDelay", 6.5)
        self.assertEqual(self.latest("DestinationName")["value_text"], "Work")
        self.assertEqual(json.loads(self.latest("DestinationLocation")["value_text"]), WORK)
        self.assertEqual(self.latest("MinutesToArrival")["value_num"], 42.5)
        self.assertEqual(self.latest("MilesToArrival")["value_num"], 21.4)
        self.assertEqual(self.latest("ExpectedEnergyPercentAtTripArrival")["value_num"], 58)
        self.assertEqual(self.latest("RouteTrafficMinutesDelay")["value_num"], 6.5)

        for signal in NAV_SIGNALS:
            self.store(signal, INVALID)

        for signal in NAV_SIGNALS:
            self.assert_latest_cleared(signal)
        self.assertIsNone(ingestor.latest_text(VIN, "DestinationName"))
        self.assertEqual(ingestor.latest_location(VIN), (None, None))

        # The invalid datum is still in the event log, with its raw payload.
        events = ingestor.db().execute(
            "SELECT value_text, value_num, raw_json FROM telemetry_events "
            "WHERE vin=? AND signal_name='DestinationName' ORDER BY id",
            (VIN,),
        ).fetchall()
        self.assertEqual(len(events), 2)
        self.assertEqual(events[0]["value_text"], "Work")
        self.assertEqual(events[1]["value_text"], "")
        self.assertIsNone(events[1]["value_num"])
        self.assertEqual(json.loads(events[1]["raw_json"]), INVALID)

    # MQTT message handling, without a broker

    def test_on_message_stores_official_mqtt_payloads(self) -> None:
        ingestor.start_trip(VIN, TS)

        # tesla/fleet-telemetry publishes one bare JSON value per field.
        self.publish("DestinationName", b'"Work"')
        self.publish("DestinationLocation", b'{"latitude":39.4821,"longitude":-0.3461}')
        self.publish("MinutesToArrival", b"42.5")
        self.assertEqual(self.latest("DestinationName")["value_text"], "Work")
        self.assertEqual(self.latest("DestinationLocation")["value_text"], '{"latitude":39.4821,"longitude":-0.3461}')
        self.assertEqual(self.latest("MinutesToArrival")["value_num"], 42.5)
        trip = self.trip()
        self.assertEqual((trip["dest_name"], trip["dest_lat"], trip["dest_lon"]), ("Work", 39.4821, -0.3461))

        # An invalid datum is published as JSON null.
        self.publish("DestinationName", b"null")
        self.publish("DestinationLocation", b"null")
        self.assert_latest_cleared("DestinationName")
        self.assert_latest_cleared("DestinationLocation")
        self.assertEqual(self.trip()["dest_name"], "Work")

    def test_on_message_handles_protojson_wrapped_payloads(self) -> None:
        self.publish("DestinationName", {"createdAt": "2025-01-15T08:05:00Z", "value": {"stringValue": "Home"}})
        self.publish("DestinationLocation", {"value": {"locationValue": HOME}})
        self.publish("MinutesToArrival", {"value": {"floatValue": 12.5}})
        self.assertEqual(self.latest("DestinationName")["value_text"], "Home")
        self.assertEqual(json.loads(self.latest("DestinationLocation")["value_text"]), HOME)
        self.assertEqual(self.latest("MinutesToArrival")["value_num"], 12.5)

        for field in NAV_SIGNALS:
            self.publish(field, {"createdAt": "2025-01-15T08:06:00Z", "value": {"invalid": True}})
        for field in NAV_SIGNALS:
            self.assert_latest_cleared(field)

    # HTTP API

    def test_trips_json_includes_destination_columns(self) -> None:
        ingestor.start_trip(VIN, TS)
        self.store("DestinationName", "Work")
        self.store("DestinationLocation", WORK)
        ingestor.finish_trip(VIN, TS)
        ingestor.start_trip(VIN, TS)  # in progress, no destination set

        server = self.serve()
        trips = self.get(server, "/trips")["trips"]

        self.assertEqual(len(trips), 2)
        self.assertEqual(trips[0]["status"], "open")
        self.assertIsNone(trips[0]["dest_name"])
        self.assertIsNone(trips[0]["dest_lat"])
        self.assertIsNone(trips[0]["dest_lon"])
        self.assertEqual(trips[1]["status"], "closed")
        self.assertEqual(trips[1]["dest_name"], "Work")
        self.assertEqual(trips[1]["dest_lat"], 39.4821)
        self.assertEqual(trips[1]["dest_lon"], -0.3461)

    def test_latest_json_reports_cleared_navigation_as_empty(self) -> None:
        self.store("DestinationName", "Work")
        self.store("DestinationLocation", WORK)
        self.store("DestinationName", INVALID)

        server = self.serve()
        rows = {row["signal_name"]: row for row in self.get(server, "/latest")["latest"]}

        self.assertEqual(rows["DestinationName"]["value_text"], "")
        self.assertIsNone(rows["DestinationName"]["value_num"])
        self.assertEqual(rows["DestinationLocation"]["value_text"], '{"latitude":39.4821,"longitude":-0.3461}')
        self.assertIsNone(rows["DestinationLocation"]["value_num"])

    # v0.4.0: Parking drain, Sentry event log, Assisted-driving km, v0.3.1 migration & telemetry config

    def test_migration_from_v031_db_keeps_rows_and_adds_v040_schema(self) -> None:
        v031 = self.tmp_dir / "v031.db"
        conn = sqlite3.connect(v031)
        conn.executescript(
            """
            CREATE TABLE telemetry_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, vin TEXT NOT NULL,
                signal_name TEXT NOT NULL, value_text TEXT, value_num REAL, raw_json TEXT
            );
            CREATE TABLE trips (
                id INTEGER PRIMARY KEY AUTOINCREMENT, vin TEXT NOT NULL, started_at TEXT NOT NULL,
                ended_at TEXT, start_lat REAL, start_lon REAL, end_lat REAL, end_lon REAL,
                start_odometer_km REAL, end_odometer_km REAL, distance_km REAL,
                start_soc REAL, end_soc REAL, max_speed_kmh REAL, dest_name TEXT, dest_lat REAL,
                dest_lon REAL, start_energy_kwh REAL, end_energy_kwh REAL, energy_used_kwh REAL,
                wh_per_km REAL, avg_speed_kmh REAL, outside_temp_sum REAL, outside_temp_count INTEGER,
                avg_outside_temp_c REAL, status TEXT NOT NULL
            );
            CREATE TABLE charges (
                id INTEGER PRIMARY KEY AUTOINCREMENT, vin TEXT NOT NULL, started_at TEXT NOT NULL,
                ended_at TEXT, start_soc REAL, end_soc REAL, energy_added_kwh REAL,
                max_power_kw REAL, charger_type TEXT, lat REAL, lon REAL, status TEXT NOT NULL,
                charger_class TEXT, fast_charger_type TEXT, cable_type TEXT, avg_power_kw REAL,
                power_sum REAL, power_count INTEGER, peak_voltage_v REAL, pack_voltage_v REAL,
                pack_current_a REAL, charge_amps REAL, phases INTEGER
            );
            CREATE TABLE vehicle_latest (
                vin TEXT NOT NULL, signal_name TEXT NOT NULL, value_text TEXT, value_num REAL,
                updated_at TEXT NOT NULL, PRIMARY KEY (vin, signal_name)
            );
            CREATE TABLE alerts (
                id INTEGER PRIMARY KEY AUTOINCREMENT, vin TEXT NOT NULL, name TEXT NOT NULL,
                audiences TEXT, started_at TEXT NOT NULL, ended_at TEXT,
                first_seen_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (vin, name, started_at)
            );
            CREATE TABLE battery_days (
                vin TEXT NOT NULL, day TEXT NOT NULL, ts TEXT NOT NULL, soc REAL, range_km REAL,
                rated_range_km REAL, range_at_100_km REAL, energy_remaining_kwh REAL,
                nominal_full_pack_kwh REAL, module_temp_min_c REAL, module_temp_max_c REAL,
                battery_heater_on INTEGER, PRIMARY KEY (vin, day)
            );
            """
        )
        conn.execute(
            "INSERT INTO trips (vin, started_at, distance_km, energy_used_kwh, wh_per_km, status) "
            "VALUES (?, ?, ?, ?, ?, 'closed')",
            (VIN, "2025-01-10T09:00:00.000000Z", 25.0, 4.0, 160.0),
        )
        conn.execute(
            "INSERT INTO charges (vin, started_at, energy_added_kwh, charger_class, status) "
            "VALUES (?, ?, ?, 'ac', 'closed')",
            (VIN, "2025-01-10T22:00:00.000000Z", 18.5),
        )
        conn.commit()
        conn.close()

        ingestor.SQLITE_PATH = str(v031)
        ingestor._db = ingestor.connect_db()

        trip = self.trip()
        self.assertEqual(trip["distance_km"], 25.0)
        self.assertEqual(trip["energy_used_kwh"], 4.0)
        self.assertIsNone(trip["assisted_km"])
        self.assertIsNone(trip["assisted_pct"])
        self.assertIsNone(trip["assisted_reset_detected"])

        tables = {
            r["name"] for r in ingestor.db().execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        self.assertIn("parking_sessions", tables)
        self.assertIn("sentry_events", tables)
        for col in ("assisted_km", "assisted_pct", "assisted_reset_detected"):
            self.assertIn(col, self.table_columns("trips"))

        # Idempotent second connect
        ingestor._db.close()
        ingestor._db = ingestor.connect_db()
        self.assertEqual(self.trip()["distance_km"], 25.0)
        self.assertEqual(self.charge()["energy_added_kwh"], 18.5)

    def test_parking_session_tracks_drain_causes_and_api(self) -> None:
        # Trip ends at Work -> starts parking session with Sentry Armed
        self.store_at("Location", MADRID_SOL, minutes(0))
        self.store_at("Soc", 82.0, minutes(0))
        self.store_at("EnergyRemaining", 61.5, minutes(0))
        self.store_at("RatedRange", 260.0, minutes(0))
        self.store_at("SentryMode", "SentryModeStateArmed", minutes(0))
        self.store_at("HvacPower", "HvacPowerStateOff", minutes(0))
        ingestor.start_trip(VIN, minutes(0))
        self.store_at("DestinationName", "Work", minutes(1))
        self.store_at("DestinationLocation", MADRID_SOL, minutes(1))
        ingestor.finish_trip(VIN, minutes(10))

        # 6 hours parked with Sentry on and one Aware + Panic event
        self.store_at("SentryMode", "SentryModeStateAware", minutes(130))
        self.store_at("SentryMode", "SentryModeStatePanic", minutes(131))
        self.store_at("SentryMode", "SentryModeStateArmed", minutes(135))
        self.store_at("Soc", 79.0, minutes(370))
        self.store_at("EnergyRemaining", 59.3, minutes(370))
        self.store_at("RatedRange", 250.0, minutes(370))

        # Next trip starts -> closes parking session
        ingestor.start_trip(VIN, minutes(370))

        server = self.serve()
        parking = self.get(server, "/parking")["sessions"]
        self.assertEqual(len(parking), 1)
        p = parking[0]
        self.assertEqual(p["status"], "closed")
        self.assertEqual(p["place_name"], "Work")
        self.assertEqual(p["duration_s"], 360 * 60)
        self.assertAlmostEqual(p["energy_lost_kwh"], 2.2, places=2)
        self.assertAlmostEqual(p["range_lost_km"], round(10.0 * ingestor.MILES_TO_KM, 1), places=1)
        self.assertAlmostEqual(p["drain_pct_per_day"], 12.0, places=1)
        self.assertEqual(p["likely_cause"], "sentry")
        self.assertFalse(p["low_confidence"])
        self.assertEqual(p["sentry_events_count"], 2)
        self.assertGreaterEqual(p["sentry_minutes"], 355.0)

        sentry = self.get(server, "/sentry")["events"]
        self.assertEqual(len(sentry), 2)
        self.assertEqual(sentry[0]["kind"], "panic")
        self.assertEqual(sentry[0]["prev_state"], "Aware")
        self.assertEqual(sentry[0]["parking_session_id"], p["id"])
        self.assertEqual(sentry[1]["kind"], "aware")
        self.assertEqual(sentry[1]["prev_state"], "Armed")

    def test_parking_session_asleep_fallback_and_causes(self) -> None:
        # Car parked with no EnergyRemaining (fallback to Soc x pack) and zero mid-parking samples
        self.store_at("Location", MADRID_SOL, minutes(0))
        self.store_at("Soc", 80.0, minutes(0))
        self.store_at("NominalFullPackEnergyKwh", 75.0, minutes(0))
        self.store_at("SentryMode", "SentryModeStateOff", minutes(0))
        self.store_at("HvacPower", "HvacPowerStateOff", minutes(0))
        ingestor.start_parking(VIN, minutes(0), place_name="Garage")

        # Update boundary directly right before charge starts (no mid-parking samples)
        ingestor.upsert_latest(VIN, "Soc", "78", 78.0, minutes(600))
        ingestor.start_charge(VIN, minutes(600))

        row = ingestor.db().execute("SELECT * FROM parking_sessions ORDER BY id DESC LIMIT 1").fetchone()
        self.assertEqual(row["status"], "closed")
        self.assertEqual(row["likely_cause"], "standby")
        self.assertEqual(row["low_confidence"], 1)
        self.assertAlmostEqual(row["energy_lost_kwh"], 1.5, places=2)  # 2% of 75 kWh

        # Overheat protection session after charge finishes
        self.store_at("EnergyRemaining", 60.0, minutes(660))
        ingestor.finish_charge(VIN, minutes(660))
        self.store_at("HvacPower", "HvacPowerStateOverheatProtect", minutes(700))
        self.store_at("HvacPower", "HvacPowerStateOff", minutes(730))
        self.store_at("EnergyRemaining", 58.9, minutes(800))
        ingestor.finish_parking(VIN, minutes(800))

        row2 = ingestor.db().execute("SELECT * FROM parking_sessions ORDER BY id DESC LIMIT 1").fetchone()
        self.assertEqual(row2["likely_cause"], "overheat_protection")
        self.assertEqual(row2["overheat_protect_active"], 1)
        self.assertAlmostEqual(row2["hvac_minutes"], 30.0, places=1)

    def test_parking_micro_stops_dropped_unless_sentry_event(self) -> None:
        self.store_at("Location", MADRID_SOL, minutes(0))
        ingestor.start_parking(VIN, minutes(0))
        ingestor.finish_parking(VIN, minutes(2))  # < 5 min, no Sentry -> pruned
        count = ingestor.db().execute("SELECT COUNT(*) AS n FROM parking_sessions").fetchone()["n"]
        self.assertEqual(count, 0)

        ingestor.start_parking(VIN, minutes(10))
        self.store_at("SentryMode", "SentryModeStateAware", minutes(11))
        ingestor.finish_parking(VIN, minutes(12))  # < 5 min, WITH Sentry -> kept
        count2 = ingestor.db().execute("SELECT COUNT(*) AS n FROM parking_sessions").fetchone()["n"]
        self.assertEqual(count2, 1)

    def test_sentry_transitions_dedupe_consecutive_same_state(self) -> None:
        self.store_at("Location", MADRID_SOL, minutes(0))
        self.store_at("SentryMode", "SentryModeStateArmed", minutes(0))
        self.store_at("SentryMode", "SentryModeStateAware", minutes(5))
        self.store_at("SentryMode", "SentryModeStateAware", minutes(6))  # duplicate
        self.store_at("SentryMode", "SentryModeStateArmed", minutes(7))
        self.store_at("SentryMode", "SentryModeStateAware", minutes(10))

        all_rows = ingestor.db().execute("SELECT kind FROM sentry_events ORDER BY id ASC").fetchall()
        self.assertEqual([r["kind"] for r in all_rows], ["armed", "aware", "armed", "aware"])

        server = self.serve()
        api_events = self.get(server, "/sentry")["events"]
        self.assertEqual(len(api_events), 2)
        self.assertTrue(all(e["kind"] == "aware" for e in api_events))

    def test_assisted_driving_km_normal_reset_and_absent(self) -> None:
        # 1. Vehicle never sent SelfDrivingMilesSinceReset -> all None
        self.store_at("Odometer", 1000.0, minutes(0))
        ingestor.start_trip(VIN, minutes(0))
        self.store_at("Odometer", 1010.0, minutes(20))
        ingestor.finish_trip(VIN, minutes(20))
        t0 = self.trip()
        self.assertIsNone(t0["assisted_km"])
        self.assertIsNone(t0["assisted_pct"])
        self.assertIsNone(t0["assisted_reset_detected"])

        # 2. Normal trip: 20 mi driven, 15 mi assisted -> 75%
        self.store_at("Odometer", 1010.0, minutes(30))
        self.store_at("MilesSinceReset", 500.0, minutes(30))
        self.store_at("SelfDrivingMilesSinceReset", 300.0, minutes(30))
        ingestor.start_trip(VIN, minutes(30))
        self.store_at("Odometer", 1030.0, minutes(60))
        self.store_at("MilesSinceReset", 520.0, minutes(60))
        self.store_at("SelfDrivingMilesSinceReset", 315.0, minutes(60))
        ingestor.finish_trip(VIN, minutes(60))
        t1 = self.trip()
        self.assertAlmostEqual(t1["assisted_km"], round(15.0 * ingestor.MILES_TO_KM, 2), places=2)
        self.assertAlmostEqual(t1["assisted_pct"], 75.0, places=1)
        self.assertEqual(t1["assisted_reset_detected"], 0)

        # 3. Counter reset mid-trip (post-reset MilesSinceReset < 90% of trip distance) -> unknown + reset=1
        self.store_at("Odometer", 1030.0, minutes(70))
        self.store_at("MilesSinceReset", 520.0, minutes(70))
        self.store_at("SelfDrivingMilesSinceReset", 315.0, minutes(70))
        ingestor.start_trip(VIN, minutes(70))
        self.store_at("Odometer", 1060.0, minutes(100))  # 30 mi driven
        self.store_at("MilesSinceReset", 5.0, minutes(100))  # reset near end
        self.store_at("SelfDrivingMilesSinceReset", 4.0, minutes(100))
        ingestor.finish_trip(VIN, minutes(100))
        t2 = self.trip()
        self.assertIsNone(t2["assisted_km"])
        self.assertIsNone(t2["assisted_pct"])
        self.assertEqual(t2["assisted_reset_detected"], 1)

        # 4. Counter reset right at start of trip -> uses post-reset values + reset=1
        self.store_at("Odometer", 1060.0, minutes(110))
        self.store_at("MilesSinceReset", 100.0, minutes(110))
        self.store_at("SelfDrivingMilesSinceReset", 80.0, minutes(110))
        ingestor.start_trip(VIN, minutes(110))
        self.store_at("Odometer", 1080.0, minutes(140))  # 20 mi driven
        self.store_at("MilesSinceReset", 20.0, minutes(140))  # reset right at trip start
        self.store_at("SelfDrivingMilesSinceReset", 12.0, minutes(140))
        ingestor.finish_trip(VIN, minutes(140))
        t3 = self.trip()
        self.assertAlmostEqual(t3["assisted_km"], round(12.0 * ingestor.MILES_TO_KM, 2), places=2)
        self.assertAlmostEqual(t3["assisted_pct"], 60.0, places=1)
        self.assertEqual(t3["assisted_reset_detected"], 1)

    def test_push_telemetry_config_keeps_all_66_fields_and_adds_v040_fields(self) -> None:
        import importlib.util

        script_path = Path(__file__).resolve().parent.parent / "scripts" / "push_telemetry_config.py"
        spec = importlib.util.spec_from_file_location("push_telemetry_config", script_path)
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        fields = mod.build_fields()
        self.assertEqual(len(fields), 68)
        self.assertEqual(fields["SentryMode"], {"interval_seconds": 10})
        self.assertEqual(fields["EnergyRemaining"], {"interval_seconds": 120, "minimum_delta": 0.1})
        self.assertEqual(fields["MilesSinceReset"], {"interval_seconds": 60, "minimum_delta": 1})
        self.assertEqual(fields["SelfDrivingMilesSinceReset"], {"interval_seconds": 60, "minimum_delta": 1})
        # Guard mirrors Tesla's server-side rule (HTTP 400 when minimum_delta < 1 on these fields).
        self.assertEqual(mod.validate_fields(fields), [])
        bad = dict(fields, SelfDrivingMilesSinceReset={"interval_seconds": 60, "minimum_delta": 0.5})
        self.assertEqual(len(mod.validate_fields(bad)), 1)
        missing = dict(fields, MilesSinceReset={"interval_seconds": 60})
        self.assertEqual(len(mod.validate_fields(missing)), 1)

    def test_assisted_driving_no_samples_stays_null_and_late_sample_finalizes_closed_trip(self) -> None:
        # Prior baseline values exist before the trip starts
        self.store_at("Odometer", 2000.0, minutes(0))
        self.store_at("MilesSinceReset", 400.0, minutes(0))
        self.store_at("SelfDrivingMilesSinceReset", 250.0, minutes(0))

        # Short 4-minute trip closes with NO MilesSinceReset / SelfDrivingMilesSinceReset samples during it
        ingestor.start_trip(VIN, minutes(10))
        self.store_at("Odometer", 2005.0, minutes(14))
        ingestor.finish_trip(VIN, minutes(14))

        t_no_sample = self.trip()
        self.assertIsNone(t_no_sample["assisted_km"])
        self.assertIsNone(t_no_sample["assisted_pct"])
        self.assertIsNone(t_no_sample["assisted_reset_detected"])

        # Delayed end-of-trip samples arrive 2 minutes after trip close (within 5-min window)
        self.store_at("MilesSinceReset", 405.0, minutes(16))
        self.store_at("SelfDrivingMilesSinceReset", 253.0, minutes(16))

        t_finalized = self.trip()
        self.assertEqual(t_finalized["id"], t_no_sample["id"])
        self.assertAlmostEqual(t_finalized["assisted_km"], round(3.0 * ingestor.MILES_TO_KM, 2), places=2)
        self.assertAlmostEqual(t_finalized["assisted_pct"], 60.0, places=1)
        self.assertEqual(t_finalized["assisted_reset_detected"], 0)

        # A second short trip closes with no samples, then a late sample arrives > 5 min later -> ignored (stays NULL)
        ingestor.start_trip(VIN, minutes(30))
        self.store_at("Odometer", 2009.0, minutes(34))
        ingestor.finish_trip(VIN, minutes(34))
        self.assertIsNone(self.trip()["assisted_km"])

        self.store_at("MilesSinceReset", 409.0, minutes(41))  # 7 min after ended_at (> 5 min window)
        self.store_at("SelfDrivingMilesSinceReset", 256.0, minutes(41))
        t_too_late = self.trip()
        self.assertIsNone(t_too_late["assisted_km"])
        self.assertIsNone(t_too_late["assisted_pct"])
        self.assertIsNone(t_too_late["assisted_reset_detected"])

    def test_tpms_retains_last_known_value_in_latest_while_logging_invalid_events(self) -> None:
        def latest_full(signal: str) -> sqlite3.Row | None:
            return ingestor.db().execute(
                "SELECT value_text, value_num, updated_at FROM vehicle_latest WHERE vin=? AND signal_name=?",
                (VIN, signal),
            ).fetchone()

        t0 = minutes(0)
        t1 = minutes(5)
        t2 = minutes(6)
        t3 = minutes(7)
        t4 = minutes(20)

        # 1. Valid TPMS pressure is stored in vehicle_latest for each corner.
        for signal, pressure in (
            ("TpmsPressureFl", 2.9),
            ("TpmsPressureFr", 2.85),
            ("TpmsPressureRl", 2.8),
            ("TpmsPressureRr", 2.75),
        ):
            self.store_at(signal, pressure, t0)
            row = latest_full(signal)
            self.assertIsNotNone(row)
            assert row is not None
            self.assertEqual(row["value_num"], pressure)
            self.assertEqual(row["updated_at"], ingestor.iso(t0))

        # 2. Invalid / empty / null TPMS samples leave previous good value and updated_at intact
        #    in vehicle_latest, while still inserting rows into telemetry_events.
        for ts, bad_value in ((t1, INVALID), (t2, ""), (t3, None)):
            self.store_at("TpmsPressureFl", bad_value, ts)
            row = latest_full("TpmsPressureFl")
            assert row is not None
            self.assertEqual(row["value_num"], 2.9)
            self.assertEqual(row["value_text"], "2.9")
            self.assertEqual(row["updated_at"], ingestor.iso(t0))

        events = ingestor.db().execute(
            "SELECT ts, value_text, value_num FROM telemetry_events WHERE vin=? AND signal_name=? ORDER BY id",
            (VIN, "TpmsPressureFl"),
        ).fetchall()
        self.assertEqual(len(events), 4)
        self.assertEqual(events[0]["value_num"], 2.9)
        for ev, expected_ts in zip(events[1:], (t1, t2, t3)):
            self.assertEqual(ev["ts"], ingestor.iso(expected_ts))
            self.assertEqual(ev["value_text"], "")
            self.assertIsNone(ev["value_num"])

        # 3. A later valid TPMS updates vehicle_latest (both value and updated_at).
        self.store_at("TpmsPressureFl", 2.95, t4)
        updated = latest_full("TpmsPressureFl")
        assert updated is not None
        self.assertEqual(updated["value_num"], 2.95)
        self.assertEqual(updated["value_text"], "2.95")
        self.assertEqual(updated["updated_at"], ingestor.iso(t4))

        # 4. Regression guard (v0.4.2): non-TPMS signals (navigation, etc.) still clear vehicle_latest.
        self.store_at("DestinationName", "Airport", t0)
        self.store_at("MinutesToArrival", 18, t0)
        self.store_at("OutsideTemp", 14.5, t0)
        self.store_at("DestinationName", INVALID, t1)
        self.store_at("MinutesToArrival", INVALID, t1)
        self.store_at("OutsideTemp", INVALID, t1)
        for cleared_signal in ("DestinationName", "MinutesToArrival", "OutsideTemp"):
            cleared = latest_full(cleared_signal)
            assert cleared is not None
            self.assertEqual(cleared["value_text"], "", cleared_signal)
            self.assertIsNone(cleared["value_num"], cleared_signal)
            self.assertEqual(cleared["updated_at"], ingestor.iso(t1), cleared_signal)


    @staticmethod
    def get_status(server: ThreadingHTTPServer, path: str) -> tuple[int, dict[str, Any]]:
        url = f"http://127.0.0.1:{server.server_address[1]}{path}"
        try:
            with urllib.request.urlopen(url, timeout=5) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as err:
            return err.code, json.loads(err.read())

    def test_trip_route_live_append_validation_and_idempotency(self) -> None:
        t0 = TS
        self.store_at("Gear", "ShiftStateD", t0)
        trip_id = int(self.trip()["id"])

        # Valid points + consecutive duplicate + invalid/null/0,0/out-of-range samples
        self.store_at("Location", {"latitude": 40.4150, "longitude": -3.7100}, t0 + timedelta(seconds=10))
        self.store_at("Location", {"latitude": 40.4150, "longitude": -3.7100}, t0 + timedelta(seconds=20))  # dup coord
        self.store_at("Location", {"latitude": 40.4150, "longitude": -3.7100}, t0 + timedelta(seconds=10))  # dup ts
        self.store_at("Location", INVALID, t0 + timedelta(seconds=25))
        self.store_at("Location", None, t0 + timedelta(seconds=26))
        self.store_at("Location", {"latitude": 0.0, "longitude": 0.0}, t0 + timedelta(seconds=27))
        self.store_at("Location", {"latitude": 95.0, "longitude": -3.70}, t0 + timedelta(seconds=28))
        self.store_at("Location", {"latitude": 40.42, "longitude": 181.0}, t0 + timedelta(seconds=29))
        self.store_at("Location", {"latitude": 40.4200, "longitude": -3.7020}, t0 + timedelta(seconds=30))
        self.store_at("Location", {"latitude": 40.4250, "longitude": -3.6940}, t0 + timedelta(seconds=40))

        # Re-ingesting the same ts with a different coordinate must not duplicate
        self.assertFalse(
            ingestor.append_trip_route_point(trip_id, t0 + timedelta(seconds=30), 40.4210, -3.7010)
        )

        # Close trip with a fresh final position in vehicle_latest
        ingestor.upsert_latest(
            VIN, "Location", json.dumps({"latitude": 40.4300, "longitude": -3.6880}), None, t0 + timedelta(seconds=50)
        )
        self.store_at("Gear", "ShiftStateP", t0 + timedelta(seconds=55))

        rows = ingestor.db().execute(
            "SELECT seq, ts, lat, lon FROM trip_route_points WHERE trip_id=? ORDER BY seq",
            (trip_id,),
        ).fetchall()
        self.assertEqual([r["seq"] for r in rows], [0, 1, 2, 3])
        self.assertEqual([(r["lat"], r["lon"]) for r in rows], [
            (40.4150, -3.7100),
            (40.4200, -3.7020),
            (40.4250, -3.6940),
            (40.4300, -3.6880),
        ])

        # Re-running finalize is strictly idempotent
        count_again = ingestor.finalize_trip_route(
            trip_id, end_ts=t0 + timedelta(seconds=55), end_lat=40.4300, end_lon=-3.6880
        )
        self.assertEqual(count_again, 4)
        rows_after = ingestor.db().execute(
            "SELECT seq, ts, lat, lon FROM trip_route_points WHERE trip_id=? ORDER BY seq",
            (trip_id,),
        ).fetchall()
        self.assertEqual([tuple(r) for r in rows], [tuple(r) for r in rows_after])

    def test_trip_route_finalize_caps_at_max_points_and_keeps_endpoints(self) -> None:
        t0 = TS
        self.store_at("Gear", "ShiftStateD", t0)
        trip_id = int(self.trip()["id"])

        total = ingestor.TRIP_ROUTE_MAX_POINTS + 500
        with ingestor.db_transaction(ingestor.db()):
            ingestor.db().executemany(
                "INSERT INTO trip_route_points (trip_id, seq, ts, lat, lon) VALUES (?, ?, ?, ?, ?)",
                [
                    (
                        trip_id,
                        i,
                        ingestor.iso(t0 + timedelta(seconds=i)),
                        40.4000 + i * 0.0001,
                        -3.7000 + i * 0.00005,
                    )
                    for i in range(total)
                ],
            )
        final_count = ingestor.finalize_trip_route(trip_id)
        self.assertEqual(final_count, ingestor.TRIP_ROUTE_MAX_POINTS)

        rows = ingestor.db().execute(
            "SELECT seq, lat, lon FROM trip_route_points WHERE trip_id=? ORDER BY seq",
            (trip_id,),
        ).fetchall()
        self.assertEqual(len(rows), ingestor.TRIP_ROUTE_MAX_POINTS)
        self.assertEqual(rows[0]["seq"], 0)
        self.assertEqual(rows[-1]["seq"], ingestor.TRIP_ROUTE_MAX_POINTS - 1)
        self.assertAlmostEqual(rows[0]["lat"], 40.4000, places=6)
        self.assertAlmostEqual(rows[0]["lon"], -3.7000, places=6)
        self.assertAlmostEqual(rows[-1]["lat"], 40.4000 + (total - 1) * 0.0001, places=6)
        self.assertAlmostEqual(rows[-1]["lon"], -3.7000 + (total - 1) * 0.00005, places=6)

        # Idempotent on second finalize
        self.assertEqual(ingestor.finalize_trip_route(trip_id), ingestor.TRIP_ROUTE_MAX_POINTS)

    def test_trip_route_backfill_from_telemetry_events(self) -> None:
        conn = ingestor.db()
        t0 = TS
        # Insert 3 trips directly (simulating pre-v0.8.0 DB rows with zero route points)
        cur1 = conn.execute(
            "INSERT INTO trips (vin, started_at, ended_at, start_lat, start_lon, end_lat, end_lon, status) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 'closed')",
            (VIN, ingestor.iso(t0), ingestor.iso(t0 + timedelta(seconds=60)), 40.41, -3.71, 40.43, -3.69),
        )
        trip_with_points = int(cur1.lastrowid)
        cur2 = conn.execute(
            "INSERT INTO trips (vin, started_at, ended_at, status) VALUES (?, ?, ?, 'closed')",
            (VIN, ingestor.iso(t0 + timedelta(hours=2)), ingestor.iso(t0 + timedelta(hours=2, minutes=5))),
        )
        empty_trip = int(cur2.lastrowid)
        cur3 = conn.execute(
            "INSERT INTO trips (vin, started_at, ended_at, status) VALUES (?, ?, NULL, 'open')",
            (VIN, ingestor.iso(t0 + timedelta(hours=4))),
        )
        open_trip_id = int(cur3.lastrowid)

        # Telemetry events around trip 1:
        # -3s (outside 2s tolerance), -1s (inside), +10s, +10s dup, invalid, 0,0, out-of-range, +61s (inside), +63s (outside)
        samples = [
            (t0 - timedelta(seconds=3), json.dumps({"latitude": 40.400, "longitude": -3.720})),
            (t0 - timedelta(seconds=1), json.dumps({"latitude": 40.410, "longitude": -3.710})),
            (t0 + timedelta(seconds=10), json.dumps({"latitude": 40.415, "longitude": -3.705})),
            (t0 + timedelta(seconds=15), json.dumps({"latitude": 40.415, "longitude": -3.705})),  # consecutive dup
            (t0 + timedelta(seconds=20), ""),  # invalid/empty
            (t0 + timedelta(seconds=25), json.dumps({"latitude": 0.0, "longitude": 0.0})),  # 0,0
            (t0 + timedelta(seconds=30), json.dumps({"latitude": -91.0, "longitude": -3.7})),  # out of range
            (t0 + timedelta(seconds=61), json.dumps({"latitude": 40.430, "longitude": -3.690})),
            (t0 + timedelta(seconds=63), json.dumps({"latitude": 40.440, "longitude": -3.680})),
            # Open trip samples
            (t0 + timedelta(hours=4, seconds=5), json.dumps({"latitude": 40.450, "longitude": -3.670})),
            (t0 + timedelta(hours=4, seconds=20), json.dumps({"latitude": 40.455, "longitude": -3.665})),
        ]
        conn.executemany(
            "INSERT INTO telemetry_events (ts, vin, signal_name, value_text) VALUES (?, ?, 'Location', ?)",
            [(ingestor.iso(ts), VIN, val) for ts, val in samples],
        )

        populated = ingestor.backfill_trip_routes(conn, now=t0 + timedelta(hours=4, minutes=1))
        self.assertEqual(populated, 2)

        r1 = conn.execute(
            "SELECT seq, lat, lon FROM trip_route_points WHERE trip_id=? ORDER BY seq", (trip_with_points,)
        ).fetchall()
        self.assertEqual([(r["lat"], r["lon"]) for r in r1], [
            (40.410, -3.710),
            (40.415, -3.705),
            (40.430, -3.690),
        ])

        r2 = conn.execute(
            "SELECT * FROM trip_route_points WHERE trip_id=?", (empty_trip,)
        ).fetchall()
        self.assertEqual(r2, [])

        r3 = conn.execute(
            "SELECT seq, lat, lon FROM trip_route_points WHERE trip_id=? ORDER BY seq", (open_trip_id,)
        ).fetchall()
        self.assertEqual([(r["lat"], r["lon"]) for r in r3], [
            (40.450, -3.670),
            (40.455, -3.665),
        ])

        # Safely repeatable (trips with points are skipped, empty trip stays empty)
        self.assertEqual(ingestor.backfill_trip_routes(conn, now=t0 + timedelta(hours=4, minutes=1)), 0)

    def test_trip_route_http_endpoint_shape_scoping_and_errors(self) -> None:
        conn = ingestor.db()
        t0 = TS
        self.store_at("Gear", "ShiftStateD", t0)
        trip_id = int(self.trip()["id"])
        self.store_at("Location", {"latitude": 40.4150, "longitude": -3.7100}, t0 + timedelta(seconds=10))
        self.store_at("Location", {"latitude": 40.4250, "longitude": -3.6950}, t0 + timedelta(seconds=20))
        self.store_at("Gear", "ShiftStateP", t0 + timedelta(seconds=30))

        # Empty trip for same VIN
        empty_id = int(
            conn.execute(
                "INSERT INTO trips (vin, started_at, ended_at, status) VALUES (?, ?, ?, 'closed')",
                (VIN, ingestor.iso(t0 + timedelta(hours=1)), ingestor.iso(t0 + timedelta(hours=2))),
            ).lastrowid
        )
        # Trip belonging to a different VIN
        other_vin = "5YJ3E1EA7KF999999"
        other_id = int(
            conn.execute(
                "INSERT INTO trips (vin, started_at, ended_at, status) VALUES (?, ?, ?, 'closed')",
                (other_vin, ingestor.iso(t0), ingestor.iso(t0 + timedelta(minutes=5))),
            ).lastrowid
        )
        ingestor.append_trip_route_point(other_id, t0, 40.5, -3.7)

        server = self.serve()

        status, body = self.get_status(server, f"/trips/{trip_id}/route")
        self.assertEqual(status, 200)
        self.assertEqual(set(body.keys()), {"trip_id", "points"})
        self.assertNotIn("vin", body)
        self.assertNotIn(VIN, json.dumps(body))
        self.assertEqual(body["trip_id"], trip_id)
        self.assertEqual(body["points"], [
            [-3.7100, 40.4150, int((t0 + timedelta(seconds=10)).timestamp())],
            [-3.6950, 40.4250, int((t0 + timedelta(seconds=20)).timestamp())],
        ])

        # Empty trip returns 200 with points: []
        status_empty, body_empty = self.get_status(server, f"/trips/{empty_id}/route")
        self.assertEqual(status_empty, 200)
        self.assertEqual(body_empty, {"trip_id": empty_id, "points": []})

        # Unknown trip id -> 404 {"error": "not_found"}
        status_missing, body_missing = self.get_status(server, "/trips/999999/route")
        self.assertEqual(status_missing, 404)
        self.assertEqual(body_missing, {"error": "not_found"})

        # Other VIN's trip is not visible -> 404 {"error": "not_found"}
        status_other, body_other = self.get_status(server, f"/trips/{other_id}/route")
        self.assertEqual(status_other, 404)
        self.assertEqual(body_other, {"error": "not_found"})

        # Strict integer parsing rejects invalid ids
        for bad in ("abc", "0", "-1", "1.5", "01"):
            bad_status, _ = self.get_status(server, f"/trips/{bad}/route")
            self.assertEqual(bad_status, 400, f"expected 400 for id={bad}")

    def test_usage_month_boundaries_filtering_and_december_rollover(self) -> None:
        conn = ingestor.db()
        # Insert events spanning Nov 30, Dec 1 (with and without microseconds), Dec 31, Jan 1
        events = [
            ("2026-11-30T23:59:59Z", VIN, "Soc"),
            ("2026-11-30T23:59:59.999999Z", VIN, "Location"),
            ("2026-12-01T00:00:00Z", VIN, "Soc"),
            ("2026-12-01T00:00:00.000000Z", VIN, "Location"),
            ("2026-12-15T12:00:00.123456Z", VIN, "connectivity"),  # excluded
            ("2026-12-15T12:00:01.000000Z", VIN, "alert:TirePressureLow"),  # included
            ("2026-12-31T23:59:59.999999Z", VIN, "VehicleSpeed"),
            ("2026-12-20T10:00:00.000000Z", "5YJ3E1EA7KF999999", "Soc"),  # other VIN excluded
            ("2027-01-01T00:00:00Z", VIN, "Soc"),
            ("2027-01-01T00:00:00.000000Z", VIN, "Location"),
        ]
        conn.executemany(
            "INSERT INTO telemetry_events (ts, vin, signal_name) VALUES (?, ?, ?)",
            events,
        )

        dec = ingestor.get_usage(conn, VIN, now=datetime(2026, 12, 15, 18, 0, tzinfo=timezone.utc))
        self.assertEqual(dec["month"], "2026-12")
        # Dec 1 (2 rows) + alert:* (1 row) + Dec 31 (1 row) = 4; connectivity & Nov 30 & Jan 1 & other VIN excluded
        self.assertEqual(dec["streaming_signals"], 4)
        self.assertEqual(dec["commands"], 0)
        self.assertEqual(dec["data_requests"], 0)
        self.assertEqual(dec["wakes"], 0)
        self.assertNotIn("vin", dec)

        jan = ingestor.get_usage(conn, VIN, now=datetime(2027, 1, 2, 0, 0, tzinfo=timezone.utc))
        self.assertEqual(jan["month"], "2027-01")
        self.assertEqual(jan["streaming_signals"], 2)

    def test_usage_counters_cli_validation_and_http_endpoint(self) -> None:
        conn = ingestor.db()
        now = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)

        # CLI valid increments (default count=1 and explicit count)
        for argv, expected in (
            (["record-api-call", "command"], {"month": "2026-12", "kind": "command", "count": 1}),
            (["record-api-call", "command", "4"], {"month": "2026-12", "kind": "command", "count": 5}),
            (["record-api-call", "data", "3"], {"month": "2026-12", "kind": "data", "count": 3}),
            (["record-api-call", "wake", "2"], {"month": "2026-12", "kind": "wake", "count": 2}),
        ):
            out, err = io.StringIO(), io.StringIO()
            with redirect_stdout(out), redirect_stderr(err):
                rc = ingestor.run_cli(argv, conn=conn, now=now)
            self.assertEqual(rc, 0, err.getvalue())
            self.assertEqual(json.loads(out.getvalue()), expected)

        # Invalid CLI invocations rejected with exit code 2
        for bad_argv in (
            [],
            ["unknown-cmd"],
            ["record-api-call"],
            ["record-api-call", "stream", "1"],
            ["record-api-call", "wake", "-1"],
            ["record-api-call", "wake", "0"],
            ["record-api-call", "wake", "1.5"],
            ["record-api-call", "wake", "abc"],
            ["record-api-call", "wake", "1", "extra"],
        ):
            out, err = io.StringIO(), io.StringIO()
            with redirect_stdout(out), redirect_stderr(err):
                rc = ingestor.run_cli(bad_argv, conn=conn, now=now)
            self.assertEqual(rc, 2, f"expected rc=2 for {bad_argv}")

        # Verify HTTP GET /usage shape (uses current UTC month from utcnow())
        cur_now = ingestor.utcnow()
        ingestor.record_api_call(conn, "wake", 3, now=cur_now)
        self.store_at("Soc", 80, cur_now)
        self.store_at("connectivity", "connected", cur_now)

        server = self.serve()
        status, body = self.get_status(server, "/usage")
        self.assertEqual(status, 200)
        self.assertEqual(
            set(body.keys()),
            {"month", "streaming_signals", "commands", "data_requests", "wakes", "as_of"},
        )
        self.assertNotIn("vin", body)
        self.assertNotIn(VIN, json.dumps(body))
        self.assertEqual(body["month"], cur_now.strftime("%Y-%m"))
        self.assertGreaterEqual(body["streaming_signals"], 1)
        self.assertGreaterEqual(body["wakes"], 3)


if __name__ == "__main__":
    unittest.main()

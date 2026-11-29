"""Unit tests for ingestor.py: a temporary SQLite file, direct calls, no MQTT connection.

Run from the repository root (needs paho-mqtt, see requirements.txt):
  python3 -m unittest discover -s telemetry/ingestor -v
"""

from __future__ import annotations

import json
import sqlite3
import tempfile
import threading
import unittest
import urllib.request
from datetime import datetime, timezone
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


if __name__ == "__main__":
    unittest.main()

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

    def publish(self, field: str, payload: bytes) -> None:
        ingestor.on_message(None, None, FakeMessage(field, payload))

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

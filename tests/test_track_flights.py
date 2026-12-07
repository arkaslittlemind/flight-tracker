import json
import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

import track_flights


class TestTrackFlights(unittest.TestCase):
    def test_to_ist_formats_utc_variants(self) -> None:
        self.assertEqual(track_flights.to_ist("2026-12-11 19:15"), "12 Dec, 12:45 AM IST")
        self.assertEqual(track_flights.to_ist("2026-12-12T20:55:00Z"), "13 Dec, 02:25 AM IST")
        self.assertEqual(track_flights.to_ist(None), "—")

    def test_parse_aviationstack_local_strips_dummy_utc_offset(self) -> None:
        # 1:15 PM CST in Chicago (UTC-6) = 19:15 UTC = 12 Dec, 12:45 AM IST
        ord_utc = track_flights.parse_aviationstack_local("2026-12-11T13:15:00+00:00", "America/Chicago")
        self.assertEqual(ord_utc, "2026-12-11 19:15")
        self.assertEqual(track_flights.to_ist(ord_utc), "12 Dec, 12:45 AM IST")

        # 8:30 PM GST in Abu Dhabi (UTC+4) = 16:30 UTC = 12 Dec, 10:00 PM IST
        auh_utc = track_flights.parse_aviationstack_local("2026-12-12T20:30:00+00:00", "Asia/Dubai")
        self.assertEqual(auh_utc, "2026-12-12 16:30")
        self.assertEqual(track_flights.to_ist(auh_utc), "12 Dec, 10:00 PM IST")

        # 2:25 AM IST in Kolkata (UTC+5:30) = 20:55 UTC prev day
        ccu_utc = track_flights.parse_aviationstack_local("2026-12-13T02:25:00+00:00", "Asia/Kolkata")
        self.assertEqual(ccu_utc, "2026-12-12 20:55")
        self.assertEqual(track_flights.to_ist(ccu_utc), "13 Dec, 02:25 AM IST")

    def test_normalize_aviationstack_item_with_adsb_fallback(self) -> None:
        item = {
            "flight_date": "2026-12-11",
            "flight_status": "active",
            "departure": {
                "iata": "ORD",
                "timezone": "America/Chicago",
                "terminal": "5",
                "gate": "M14",
                "delay": 15,
                "scheduled": "2026-12-11T13:15:00+00:00",
                "estimated": "2026-12-11T13:30:00+00:00",
                "actual": "2026-12-11T13:30:00+00:00",
            },
            "arrival": {
                "iata": "AUH",
                "timezone": "Asia/Dubai",
                "terminal": "A",
                "baggage": None,
                "delay": 10,
                "scheduled": "2026-12-12T12:35:00+00:00",
                "estimated": "2026-12-12T12:45:00+00:00",
                "actual": None,
            },
            "aircraft": {"icao": "B789"},
            "live": None,
        }
        with patch(
            "track_flights.fetch_adsb_lol",
            return_value={"lat": 50.1, "lng": -10.2, "alt": 11200, "speed": 900, "dir": 65},
        ):
            norm = track_flights.normalize_aviationstack_item("EY10", item)

        self.assertEqual(norm["dep_time_utc"], "2026-12-11 19:15")
        self.assertEqual(norm["dep_actual_utc"], "2026-12-11 19:30")
        self.assertEqual(norm["arr_time_utc"], "2026-12-12 08:35")
        self.assertEqual(norm["arr_estimated_utc"], "2026-12-12 08:45")
        self.assertEqual(norm["lat"], 50.1)
        self.assertEqual(norm["speed"], 900)

    def test_in_active_window_boundaries(self) -> None:
        start = track_flights.DEFAULT_WINDOW_START
        end = track_flights.DEFAULT_WINDOW_END
        self.assertFalse(track_flights.in_active_window(datetime(2026, 12, 11, 19, 59, tzinfo=track_flights.IST), start, end))
        self.assertTrue(track_flights.in_active_window(datetime(2026, 12, 11, 20, 0, tzinfo=track_flights.IST), start, end))
        self.assertTrue(track_flights.in_active_window(datetime(2026, 12, 13, 2, 25, tzinfo=track_flights.IST), start, end))
        self.assertFalse(track_flights.in_active_window(datetime(2026, 12, 13, 8, 1, tzinfo=track_flights.IST), start, end))

        # Dec 7-8 window and Dec 11-13 window both active; gap days stay skipped.
        self.assertFalse(track_flights.in_any_active_window(datetime(2026, 12, 7, 11, 59, tzinfo=track_flights.IST)))
        self.assertTrue(track_flights.in_any_active_window(datetime(2026, 12, 7, 12, 30, tzinfo=track_flights.IST)))
        self.assertTrue(track_flights.in_any_active_window(datetime(2026, 12, 8, 2, 25, tzinfo=track_flights.IST)))
        self.assertFalse(track_flights.in_any_active_window(datetime(2026, 12, 9, 14, 0, tzinfo=track_flights.IST)))
        self.assertTrue(track_flights.in_any_active_window(datetime(2026, 12, 12, 14, 0, tzinfo=track_flights.IST)))

    def test_format_flight_active_with_telemetry_and_delay(self) -> None:
        sample = {
            "status": "active",
            "dep_iata": "ORD",
            "arr_iata": "AUH",
            "dep_time_utc": "2026-12-11 19:15",
            "dep_actual_utc": "2026-12-11 19:35",
            "arr_time_utc": "2026-12-12 08:35",
            "arr_estimated_utc": "2026-12-12 08:50",
            "dep_terminal": "5",
            "dep_gate": "M14",
            "arr_terminal": "A",
            "dep_delayed": 20,
            "lat": 48.1234,
            "lng": 16.5678,
            "alt": 11200,
            "speed": 910,
        }
        rendered = track_flights.format_flight("EY10", sample)
        self.assertIn("✈️ <b>EY10 (ORD → AUH)</b> — <code>ACTIVE</code>", rendered)
        self.assertIn("Actual: <b>12 Dec, 01:05 AM IST</b> (T5 Gate M14)", rendered)
        self.assertIn("Est: <b>12 Dec, 02:20 PM IST</b> (TA)", rendered)
        self.assertIn("Dep +20m", rendered)
        self.assertIn("Alt 11200m, 910 km/h", rendered)
        self.assertIn("https://maps.google.com/?q=48.1234%2C16.5678", rendered)

    def test_serialize_and_write_snapshot(self) -> None:
        now_ist = datetime(2026, 12, 12, 14, 0, tzinfo=track_flights.IST)
        snap = track_flights.serialize_flight(
            "EY220",
            {
                "status": "scheduled",
                "dep_iata": "AUH",
                "arr_iata": "CCU",
                "dep_time_utc": "2026-12-12 16:30",
                "arr_time_utc": "2026-12-12 20:55",
                "aircraft_icao": "A21N",
            },
        )
        self.assertEqual(snap["dep_best_ist"], "12 Dec, 10:00 PM IST")
        self.assertEqual(snap["arr_best_ist"], "13 Dec, 02:25 AM IST")

        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / "data" / "status.json"
            track_flights.write_status_snapshot(out_path, [snap], now_ist, source="aviationstack")
            loaded = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(loaded["source"], "aviationstack")
            self.assertEqual(loaded["flights"][0]["flight_iata"], "EY220")

    def test_main_writes_snapshot_without_telegram_and_skips_outside_window(self) -> None:
        outside_now = datetime(2026, 12, 6, 13, 50, tzinfo=track_flights.IST)

        with (
            patch("track_flights.datetime") as mock_dt,
            patch("track_flights.send_telegram") as mock_send,
            patch.dict(os.environ, {"FORCE_SEND": "0"}, clear=True),
        ):
            mock_dt.now.return_value = outside_now
            mock_dt.fromisoformat.side_effect = datetime.fromisoformat
            self.assertEqual(track_flights.main(), 0)
            mock_send.assert_not_called()

        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / "status.json"
            with (
                patch("track_flights.datetime") as mock_dt,
                patch("track_flights.fetch_flight", return_value={"status": "scheduled", "dep_iata": "AUH", "arr_iata": "CCU"}),
                patch("track_flights.send_telegram") as mock_send,
                patch.dict(
                    os.environ,
                    {
                        "FORCE_SEND": "1",
                        "AIRLABS_API_KEY": "al_key",
                        "AVIATIONSTACK_API_KEY": "av_key",
                        "FLIGHTS": "EY220",
                        "STATUS_JSON_PATH": str(out_path),
                    },
                    clear=True,
                ),
            ):
                mock_dt.now.return_value = outside_now
                mock_dt.fromisoformat.side_effect = datetime.fromisoformat
                self.assertEqual(track_flights.main(), 0)
                mock_send.assert_not_called()
                loaded = json.loads(out_path.read_text(encoding="utf-8"))
                self.assertEqual(loaded["source"], "airlabs")
                self.assertEqual(loaded["flights"][0]["flight_iata"], "EY220")

    def test_provider_priority_and_fallback_to_aviationstack(self) -> None:
        with patch.dict(
            os.environ,
            {"AIRLABS_API_KEY": "al_key", "AVIATIONSTACK_API_KEY": "av_key"},
            clear=True,
        ):
            providers = track_flights.resolve_providers()
        self.assertEqual(providers, [("airlabs", "al_key"), ("aviationstack", "av_key")])

        def fake_fetch(flight_iata: str, provider: str, api_key: str) -> dict:
            if provider == "airlabs":
                raise RuntimeError("AirLabs temporary outage")
            return {"status": "active", "dep_iata": "ORD", "arr_iata": "AUH"}

        with patch("track_flights.fetch_flight", side_effect=fake_fetch):
            info, used = track_flights.fetch_flight_with_fallback("EY10", providers)
        self.assertEqual(used, "aviationstack")
        self.assertEqual(info["status"], "active")

    def test_fetch_adsb_lol_tries_etd76t_before_etd10(self) -> None:
        calls = []

        def fake_get_json(url: str) -> dict:
            calls.append(url)
            if url.endswith("/ETD76T"):
                return {"ac": [{"lat": 29.1, "lon": 45.2, "alt_baro": 39000, "gs": 480, "track": 118}]}
            return {"ac": []}

        with patch("track_flights._http_get_json", side_effect=fake_get_json):
            res = track_flights.fetch_adsb_lol("EY10")
        self.assertEqual(calls, ["https://api.adsb.lol/v2/callsign/ETD76T"])
        self.assertIsNotNone(res)
        self.assertEqual(res["lat"], 29.1)
        self.assertEqual(res["lng"], 45.2)
        self.assertEqual(res["dir"], 118)


if __name__ == "__main__":
    unittest.main()

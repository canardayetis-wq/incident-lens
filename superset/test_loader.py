"""python3 -m unittest superset/test_loader.py (standard library only; no network)."""

import os
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import loader  # noqa: E402

SINCE = 1_797_000_000_000
EPOCH = "epoch-1"


def event(seq: int, time: int, status: int = 201, method: str = "POST", route: str = "/api/tasks") -> dict:
    return {"seq": seq, "time": time, "method": method, "route": route, "status": status,
            "durationMs": 12.5, "injected": status == 500}


class FakeApi:
    """The events API over a fixed list: 'newest' order, 'to' exclusive, at most `page` rows."""

    def __init__(self, events, now, since=SINCE, page=5000, epoch=EPOCH):
        self.events, self.now, self.since, self.page, self.epoch = events, now, since, page, epoch
        self.calls = []
        self.on_page = None  # called with the page number (1, 2, ...) before a page is answered

    def __call__(self, path, params=None):
        self.calls.append((path, params))
        history = {"epoch": self.epoch, "since": self.since, "now": self.now}
        if path == "/api/v1/health":
            return {"ok": True, **history, "events": len(self.events)}
        if self.on_page:
            self.on_page(sum(1 for c in self.calls if c[0] == "/api/v1/requests"))
            history["epoch"] = self.epoch
        found = [e for e in self.events if params["from"] <= e["time"] < params["to"]][::-1]
        return {**history, "matched": len(found), "rows": found[: min(params["limit"], self.page)]}


class LoaderTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.con = loader.connect(os.path.join(self.dir.name, "data", "tasks.db"))

    def tearDown(self):
        self.con.close()
        self.dir.cleanup()

    def rows(self):
        return self.con.execute(
            "SELECT history, seq, ts, endpoint, status, status_class, is_error, duration_ms, injected "
            "FROM requests ORDER BY seq").fetchall()

    def test_copies_events_with_derived_columns(self):
        api = FakeApi([event(1, SINCE + 1500), event(2, SINCE + 2000, 500, "GET", "/api/tasks/{id}")], SINCE + 3000)
        self.assertEqual(loader.sync(self.con, api), 2)
        self.assertEqual(self.rows(), [
            (EPOCH, 1, loader.ts_text(SINCE + 1500), "POST /api/tasks", 201, "2xx", 0, 12.5, 0),
            (EPOCH, 2, loader.ts_text(SINCE + 2000), "GET /api/tasks/{id}", 500, "5xx", 1, 12.5, 1),
        ])

    def test_text_time_is_utc_with_milliseconds(self):
        self.assertEqual(loader.ts_text(0), "1970-01-01 00:00:00.000")
        self.assertEqual(loader.ts_text(1_797_588_930_123), "2026-12-18 10:15:30.123")

    def test_second_pass_adds_only_new_events(self):
        events = [event(i, SINCE + i * 100) for i in range(1, 11)]
        api = FakeApi(events[:5], SINCE + 600)
        self.assertEqual(loader.sync(self.con, api), 5)
        api.events, api.now = events, SINCE + 2000
        self.assertEqual(loader.sync(self.con, api), 5)
        self.assertEqual(loader.sync(self.con, api), 0)
        self.assertEqual([r[1] for r in self.rows()], list(range(1, 11)))
        # The second pass starts a few seconds before the last stored event, not at the beginning.
        self.assertEqual(api.calls[-1][1]["from"], max(SINCE, SINCE + 1000 - loader.OVERLAP_MS))

    def test_pages_backwards_when_the_limit_cuts(self):
        events = [event(i, SINCE + i * 10) for i in range(1, 26)]
        api = FakeApi(events, SINCE + 1000, page=7)
        self.assertEqual(loader.sync(self.con, api), 25)
        self.assertEqual(len(self.rows()), 25)
        self.assertGreater(len(api.calls), 4)

    def test_a_restarted_proxy_starts_a_new_history(self):
        loader.sync(self.con, FakeApi([event(1, SINCE + 100)], SINCE + 200))
        later = SINCE + 50_000
        loader.sync(self.con, FakeApi([event(1, later + 100)], later + 200, since=later, epoch="epoch-2"))
        self.assertEqual([(r[0], r[1]) for r in self.rows()], [(EPOCH, 1), ("epoch-2", 1)])

    def test_eviction_moves_since_but_does_not_duplicate_rows(self):
        # Review finding 1: 'since' moves forward when the proxy evicts old events; the history
        # is still the same, so the events already stored must not come back under a new key.
        events = [event(i, SINCE + i * 100) for i in range(1, 11)]
        loader.sync(self.con, FakeApi(events, SINCE + 1100))
        more = events[5:] + [event(i, SINCE + i * 100) for i in range(11, 13)]
        loader.sync(self.con, FakeApi(more, SINCE + 1300, since=SINCE + 501))
        self.assertEqual([r[1] for r in self.rows()], list(range(1, 13)))
        self.assertEqual({r[0] for r in self.rows()}, {EPOCH})

    def test_a_failed_page_keeps_nothing_and_the_next_pass_reads_everything(self):
        # Review finding 2: with newest-first pages, keeping the first page of a failed pass made
        # the next pass start above the pages that were never read.
        events = [event(i, SINCE + i * 100) for i in range(1, 11)]
        api = FakeApi(events, SINCE + 1100, page=3)

        def fail_second(n):
            if n == 2:
                raise OSError("connection reset")

        api.on_page = fail_second
        with self.assertRaises(OSError):
            loader.sync(self.con, api)
        self.assertEqual(self.rows(), [])
        api.on_page = None
        self.assertEqual(loader.sync(self.con, api), 10)
        self.assertEqual([r[1] for r in self.rows()], list(range(1, 11)))

    def test_a_proxy_restart_during_a_pass_keeps_nothing(self):
        events = [event(i, SINCE + i * 100) for i in range(1, 11)]
        api = FakeApi(events, SINCE + 1100, page=3)

        def restart(n):
            if n == 2:
                api.epoch = "epoch-2"

        api.on_page = restart
        with self.assertRaises(loader.HistoryChanged):
            loader.sync(self.con, api)
        self.assertEqual(self.rows(), [])

    def test_first_pass_reads_back_at_most_the_backfill(self):
        now = SINCE + 10 * 3600 * 1000
        old, recent = event(1, SINCE + 1000), event(2, now - 60_000)
        api = FakeApi([old, recent], now)
        loader.sync(self.con, api)
        self.assertEqual([r[1] for r in self.rows()], [2])
        self.assertEqual(api.calls[1][1]["from"], now - loader.BACKFILL_SEC * 1000)

    def test_a_table_from_the_old_key_is_dropped_once(self):
        # Review recheck: rows keyed by the old history start would be counted again under the epoch.
        path = os.path.join(self.dir.name, "old.db")
        old = sqlite3.connect(path)
        old.executescript(loader.SCHEMA)
        old.execute("INSERT INTO requests VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", loader.to_row(str(SINCE), event(1, SINCE + 1)))
        old.commit()
        old.close()
        con = loader.connect(path)
        self.assertEqual(con.execute("SELECT COUNT(*) FROM requests").fetchone(), (0,))
        con.execute("INSERT INTO requests VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", loader.to_row(EPOCH, event(1, SINCE + 1)))
        con.commit()
        con.close()
        con = loader.connect(path)  # the second connect keeps the new rows
        self.assertEqual(con.execute("SELECT COUNT(*) FROM requests").fetchone(), (1,))
        con.close()

    def test_old_rows_are_deleted_after_the_retention(self):
        now = SINCE + loader.RETAIN_SEC * 1000 + 10_000
        self.con.execute("INSERT INTO requests VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                         loader.to_row(EPOCH, event(1, SINCE + 1)))
        loader.sync(self.con, FakeApi([], now))
        self.assertEqual(self.rows(), [])


if __name__ == "__main__":
    unittest.main()

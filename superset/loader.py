"""Copies the proxy's request history (proxy/events_api.ts, REST) into a SQLite table for Superset.

Python standard library only, so it runs in the Superset image without extra packages.
Rows hold no paths, ids, query strings or bodies: only what the events API exposes.
"""

import json
import os
import sqlite3
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

EVENTS_URL = os.environ.get("EVENTS_URL", "http://proxy:9092").rstrip("/")
DB_PATH = os.environ.get("TASKS_DB", "/app/superset_home/data/tasks.db")
INTERVAL_SEC = float(os.environ.get("LOADER_INTERVAL_SEC", "5"))
BACKFILL_SEC = int(os.environ.get("LOADER_BACKFILL_SEC", "7200"))
RETAIN_SEC = int(os.environ.get("LOADER_RETAIN_SEC", str(3 * 24 * 3600)))
PAGE = 5000  # the API's maximum rows per request
OVERLAP_MS = 5000  # re-read the last seconds: an event may be recorded slightly out of order

SCHEMA = """
CREATE TABLE IF NOT EXISTS requests (
  history     TEXT    NOT NULL, -- the proxy's history epoch; a proxy restart starts a new one
  seq         INTEGER NOT NULL, -- position in that history
  time_ms     INTEGER NOT NULL,
  ts          TEXT    NOT NULL, -- UTC, 'YYYY-MM-DD HH:MM:SS.fff'
  method      TEXT    NOT NULL,
  route       TEXT    NOT NULL,
  endpoint    TEXT    NOT NULL, -- method and route, e.g. 'POST /api/tasks'
  status      INTEGER NOT NULL,
  status_class TEXT   NOT NULL, -- '2xx', '4xx', '5xx'
  is_error    INTEGER NOT NULL, -- 1 for HTTP 5xx, as in the Grafana panels
  duration_ms REAL    NOT NULL,
  injected    INTEGER NOT NULL, -- 1 when a controlled fault answered or delayed the request
  PRIMARY KEY (history, seq)
);
CREATE INDEX IF NOT EXISTS requests_ts ON requests (ts);
CREATE INDEX IF NOT EXISTS requests_time ON requests (history, time_ms);
"""


SCHEMA_VERSION = 2  # 2: rows keyed by the proxy's history epoch (1 used the history's start time)


def connect(path: str = DB_PATH) -> sqlite3.Connection:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    con = sqlite3.connect(path, timeout=30)
    con.execute("PRAGMA journal_mode=WAL")
    (version,) = con.execute("PRAGMA user_version").fetchone()
    if version < SCHEMA_VERSION:
        # Rows under the old key would be counted again under the new one, so they are dropped;
        # the next pass reads the proxy's history back again (up to LOADER_BACKFILL_SEC).
        con.execute("DROP TABLE IF EXISTS requests")
        con.executescript(SCHEMA)
        con.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        con.commit()
    con.executescript(SCHEMA)
    return con


def ts_text(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]


def to_row(history: str, e: dict) -> tuple:
    status = int(e["status"])
    return (
        history,
        int(e["seq"]),
        int(e["time"]),
        ts_text(int(e["time"])),
        e["method"],
        e["route"],
        f'{e["method"]} {e["route"]}',
        status,
        f"{status // 100}xx",
        1 if status >= 500 else 0,
        float(e["durationMs"]),
        1 if e.get("injected") else 0,
    )


def get_json(path: str, params: dict | None = None) -> dict:
    url = f"{EVENTS_URL}{path}"
    if params:
        url += "?" + urllib.parse.urlencode(params)
    with urllib.request.urlopen(url, timeout=10) as r:
        return json.load(r)


def insert(con: sqlite3.Connection, history: str, events: list) -> int:
    before = con.total_changes
    con.executemany(
        "INSERT OR IGNORE INTO requests VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        [to_row(history, e) for e in events],
    )
    return con.total_changes - before


class HistoryChanged(Exception):
    """The proxy restarted while a pass was reading it."""


def sync(con: sqlite3.Connection, fetch=get_json) -> int:
    """One pass: read every event since the last stored one. Returns the number of new rows.

    A pass is all or nothing. The newest rows come first, so a pass that stopped half way and kept
    its rows would start the next pass above the pages it never read; it is rolled back instead.
    """
    health = fetch("/api/v1/health")
    history, since, now = str(health["epoch"]), int(health["since"]), int(health["now"])
    try:
        (last,) = con.execute("SELECT MAX(time_ms) FROM requests WHERE history = ?", (history,)).fetchone()
        start = max(since, (last - OVERLAP_MS) if last else now - BACKFILL_SEC * 1000)
        added, end = 0, now
        while end > start:
            page = fetch("/api/v1/requests", {"from": start, "to": end, "limit": PAGE, "order": "newest"})
            if str(page["epoch"]) != history:
                raise HistoryChanged("the proxy restarted during this pass")
            rows = page["rows"]
            added += insert(con, history, rows)
            if page["matched"] <= len(rows) or not rows:
                break
            # Newest first and cut: continue below the oldest row returned ('to' is exclusive).
            oldest = min(int(e["time"]) for e in rows)
            if oldest + 1 >= end:
                break  # more than a page in one millisecond; never seen at demo rates
            end = oldest + 1
        con.execute("DELETE FROM requests WHERE time_ms < ?", (now - RETAIN_SEC * 1000,))
        con.commit()
        return added
    except BaseException:
        con.rollback()
        raise


def connect_retrying() -> sqlite3.Connection:
    """Superset's start-up may hold the file for a moment; wait rather than exit."""
    while True:
        try:
            return connect()
        except sqlite3.OperationalError as exc:
            print(f"loader: {exc}; retrying", flush=True)
            time.sleep(INTERVAL_SEC)


def main() -> None:
    con = connect_retrying()
    once = "--once" in sys.argv
    print(f"loader: {EVENTS_URL} -> {DB_PATH}", flush=True)
    while True:
        try:
            n = sync(con)
            if n:
                print(f"loader: {n} new requests", flush=True)
        except Exception as exc:  # the proxy may restart; keep trying
            print(f"loader: {exc}", flush=True)
        if once:
            return
        time.sleep(INTERVAL_SEC)


if __name__ == "__main__":
    main()

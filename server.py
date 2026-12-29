#!/usr/bin/env python3
"""Zero-dependency HTTP + SQLite backend for the Ration Store Stock Management System."""

import datetime
import json
import mimetypes
import os
import re
import sqlite3
import threading
import uuid
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "ration_store.db"
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8000"))
MAX_BODY_BYTES = 10 * 1024 * 1024  # 10 MB

STORES = [
    {"id": "dhasambail", "name": "Dhasambail"},
    {"id": "kothalam", "name": "Kothalam"},
    {"id": "murukalnatham", "name": "Murukalnatham"},
    {"id": "gundankadu", "name": "Gundankadu"},
    {"id": "chinnavartampatti", "name": "Chinnavartampatti"},
]
STORE_IDS = {s["id"] for s in STORES}

DEFAULT_ITEMS = [
    {"name": "suger", "unit": "kg", "rate": 25.0, "opening": 0.0, "low": 10.0},
    {"name": "TD", "unit": "kg", "rate": 30.0, "opening": 0.0, "low": 10.0},
    {"name": "P oil", "unit": "litre", "rate": 25.0, "opening": 0.0, "low": 10.0},
    {"name": "Rice", "unit": "kg", "rate": 0.0, "opening": 0.0, "low": 10.0},
    {"name": "AAY Rice", "unit": "kg", "rate": 0.0, "opening": 0.0, "low": 10.0},
    {"name": "Weet", "unit": "kg", "rate": 0.0, "opening": 0.0, "low": 10.0},
    {"name": "Raagi", "unit": "kg", "rate": 0.0, "opening": 0.0, "low": 10.0},
    {"name": "AAY Suger", "unit": "kg", "rate": 13.5, "opening": 0.0, "low": 10.0},
    {"name": "KO", "unit": "litre", "rate": 15.6, "opening": 0.0, "low": 10.0},
]

MONTH_RE = re.compile(r"^\d{4}-\d{2}$")
DB_LOCK = threading.Lock()


def current_month() -> str:
    now = datetime.datetime.now()
    return f"{now.year:04d}-{now.month:02d}"


def now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def to_float(value, default: float = 0.0) -> float:
    try:
        n = float(value)
        return n if n == n else default  # guard NaN
    except (TypeError, ValueError):
        return default


def make_uid() -> str:
    return uuid.uuid4().hex[:14]


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    return conn


def init_db() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with DB_LOCK, get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS stores (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                sort_order INTEGER NOT NULL,
                active_month TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS items (
                id TEXT PRIMARY KEY,
                store_id TEXT NOT NULL,
                name TEXT NOT NULL,
                unit TEXT NOT NULL,
                rate REAL NOT NULL DEFAULT 0,
                opening REAL NOT NULL DEFAULT 0,
                opening_val REAL,
                low REAL NOT NULL DEFAULT 10,
                sort_order INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_items_store ON items(store_id, sort_order);

            CREATE TABLE IF NOT EXISTS transactions (
                id TEXT PRIMARY KEY,
                store_id TEXT NOT NULL,
                type TEXT NOT NULL CHECK(type IN ('IN', 'OUT')),
                item_id TEXT NOT NULL,
                item_name TEXT NOT NULL,
                unit TEXT NOT NULL,
                party TEXT NOT NULL DEFAULT '',
                qty REAL NOT NULL,
                rate REAL NOT NULL,
                total REAL NOT NULL,
                date TEXT NOT NULL,
                ref TEXT NOT NULL DEFAULT '',
                FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_tx_store ON transactions(store_id, date);

            CREATE TABLE IF NOT EXISTS closed_months (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                store_id TEXT NOT NULL,
                month TEXT NOT NULL,
                closed_at TEXT NOT NULL,
                opening_qty REAL NOT NULL DEFAULT 0,
                opening_val REAL NOT NULL DEFAULT 0,
                purchase_val REAL NOT NULL DEFAULT 0,
                sales_val REAL NOT NULL DEFAULT 0,
                closing_qty REAL NOT NULL DEFAULT 0,
                closing_val REAL NOT NULL DEFAULT 0,
                prev_openings_json TEXT NOT NULL DEFAULT '[]',
                transactions_json TEXT NOT NULL DEFAULT '[]',
                FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_closed_store ON closed_months(store_id, id DESC);
            """
        )

        month = current_month()
        for idx, s in enumerate(STORES):
            conn.execute(
                """
                INSERT OR IGNORE INTO stores (id, name, sort_order, active_month)
                VALUES (?, ?, ?, ?)
                """,
                (s["id"], s["name"], idx, month),
            )
            count = conn.execute(
                "SELECT COUNT(*) FROM items WHERE store_id = ?", (s["id"],)
            ).fetchone()[0]
            if count == 0:
                for item_idx, d in enumerate(DEFAULT_ITEMS):
                    conn.execute(
                        """
                        INSERT INTO items (id, store_id, name, unit, rate, opening, opening_val, low, sort_order)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            make_uid(),
                            s["id"],
                            d["name"],
                            d["unit"],
                            d["rate"],
                            d["opening"],
                            d["opening"] * d["rate"],
                            d["low"],
                            item_idx,
                        ),
                    )

        conn.execute(
            "INSERT OR IGNORE INTO meta (key, value) VALUES ('active_store', ?)",
            (STORES[0]["id"],),
        )
        conn.execute(
            "INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1')"
        )
        conn.execute(
            "INSERT OR IGNORE INTO meta (key, value) VALUES ('updated_at', ?)",
            (now_iso(),),
        )
        conn.commit()


def read_all_data() -> dict:
    with DB_LOCK, get_conn() as conn:
        meta_rows = {
            row["key"]: row["value"]
            for row in conn.execute("SELECT key, value FROM meta").fetchall()
        }
        active_store = meta_rows.get("active_store", STORES[0]["id"])
        if active_store not in STORE_IDS:
            active_store = STORES[0]["id"]

        stores_payload = {}
        store_rows = conn.execute(
            "SELECT id, name, active_month FROM stores ORDER BY sort_order ASC"
        ).fetchall()

        for sr in store_rows:
            sid = sr["id"]
            item_rows = conn.execute(
                """
                SELECT id, name, unit, rate, opening, opening_val, low
                FROM items
                WHERE store_id = ?
                ORDER BY sort_order ASC, rowid ASC
                """,
                (sid,),
            ).fetchall()
            items = []
            for ir in item_rows:
                item = {
                    "id": ir["id"],
                    "name": ir["name"],
                    "unit": ir["unit"],
                    "rate": ir["rate"],
                    "opening": ir["opening"],
                    "low": ir["low"],
                }
                if ir["opening_val"] is not None:
                    item["openingVal"] = ir["opening_val"]
                items.append(item)

            tx_rows = conn.execute(
                """
                SELECT id, type, item_id, item_name, unit, party, qty, rate, total, date, ref
                FROM transactions
                WHERE store_id = ?
                ORDER BY date ASC, rowid ASC
                """,
                (sid,),
            ).fetchall()
            transactions = [
                {
                    "id": tr["id"],
                    "type": tr["type"],
                    "itemId": tr["item_id"],
                    "itemName": tr["item_name"],
                    "unit": tr["unit"],
                    "party": tr["party"],
                    "qty": tr["qty"],
                    "rate": tr["rate"],
                    "total": tr["total"],
                    "date": tr["date"],
                    "ref": tr["ref"],
                }
                for tr in tx_rows
            ]

            cm_rows = conn.execute(
                """
                SELECT month, closed_at, opening_qty, opening_val, purchase_val,
                       sales_val, closing_qty, closing_val, prev_openings_json,
                       transactions_json
                FROM closed_months
                WHERE store_id = ?
                ORDER BY id DESC
                """,
                (sid,),
            ).fetchall()
            closed_months = []
            for cm in cm_rows:
                try:
                    prev_openings = json.loads(cm["prev_openings_json"])
                except json.JSONDecodeError:
                    prev_openings = []
                try:
                    cm_tx = json.loads(cm["transactions_json"])
                except json.JSONDecodeError:
                    cm_tx = []
                closed_months.append(
                    {
                        "month": cm["month"],
                        "closedAt": cm["closed_at"],
                        "openingQty": cm["opening_qty"],
                        "openingVal": cm["opening_val"],
                        "purchaseVal": cm["purchase_val"],
                        "salesVal": cm["sales_val"],
                        "closingQty": cm["closing_qty"],
                        "closingVal": cm["closing_val"],
                        "prevOpenings": prev_openings,
                        "transactions": cm_tx,
                    }
                )

            stores_payload[sid] = {
                "items": items,
                "transactions": transactions,
                "month": sr["active_month"] or current_month(),
                "closedMonths": closed_months,
            }

        return {
            "stores": stores_payload,
            "activeStore": active_store,
            "updatedAt": meta_rows.get("updated_at", now_iso()),
        }


def write_all_data(payload: dict) -> dict:
    if not isinstance(payload, dict) or not isinstance(payload.get("stores"), dict):
        raise ValueError("Payload must include a 'stores' object.")

    incoming_stores = payload["stores"]
    active_store = str(payload.get("activeStore", STORES[0]["id"]))
    if active_store not in STORE_IDS:
        active_store = STORES[0]["id"]

    ts = now_iso()
    with DB_LOCK, get_conn() as conn:
        for idx, s in enumerate(STORES):
            sid = s["id"]
            sdb = incoming_stores.get(sid)
            if not isinstance(sdb, dict):
                continue

            month = str(sdb.get("month") or current_month())
            if not MONTH_RE.match(month):
                month = current_month()

            conn.execute(
                """
                INSERT INTO stores (id, name, sort_order, active_month)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order, active_month = excluded.active_month
                """,
                (sid, s["name"], idx, month),
            )

            items = sdb.get("items")
            if isinstance(items, list):
                conn.execute("DELETE FROM items WHERE store_id = ?", (sid,))
                seen_ids = set()
                for item_idx, it in enumerate(items):
                    if not isinstance(it, dict):
                        continue
                    name = str(it.get("name", "")).strip()
                    if not name:
                        continue
                    iid = str(it.get("id") or make_uid())
                    if iid in seen_ids:
                        iid = make_uid()
                    seen_ids.add(iid)
                    raw_open_val = it.get("openingVal")
                    open_val = (
                        to_float(raw_open_val)
                        if raw_open_val is not None and raw_open_val != ""
                        else None
                    )
                    conn.execute(
                        """
                        INSERT INTO items (id, store_id, name, unit, rate, opening, opening_val, low, sort_order)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            iid,
                            sid,
                            name,
                            str(it.get("unit") or "kg"),
                            max(0.0, to_float(it.get("rate"))),
                            max(0.0, to_float(it.get("opening"))),
                            open_val,
                            max(0.0, to_float(it.get("low"), 10.0)),
                            item_idx,
                        ),
                    )

            txs = sdb.get("transactions")
            if isinstance(txs, list):
                conn.execute("DELETE FROM transactions WHERE store_id = ?", (sid,))
                seen_tx = set()
                for t in txs:
                    if not isinstance(t, dict):
                        continue
                    tx_type = str(t.get("type", "")).upper()
                    if tx_type not in ("IN", "OUT"):
                        continue
                    tid = str(t.get("id") or make_uid())
                    if tid in seen_tx:
                        tid = make_uid()
                    seen_tx.add(tid)
                    qty = to_float(t.get("qty"))
                    rate = max(0.0, to_float(t.get("rate")))
                    total = to_float(t.get("total"), qty * rate)
                    conn.execute(
                        """
                        INSERT INTO transactions (id, store_id, type, item_id, item_name, unit, party, qty, rate, total, date, ref)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            tid,
                            sid,
                            tx_type,
                            str(t.get("itemId") or ""),
                            str(t.get("itemName") or ""),
                            str(t.get("unit") or "kg"),
                            str(t.get("party") or ""),
                            qty,
                            rate,
                            total,
                            str(t.get("date") or ""),
                            str(t.get("ref") or ""),
                        ),
                    )

            closed = sdb.get("closedMonths")
            if isinstance(closed, list):
                conn.execute("DELETE FROM closed_months WHERE store_id = ?", (sid,))
                # Store oldest first so ORDER BY id DESC returns newest first
                for cm in reversed(closed):
                    if not isinstance(cm, dict):
                        continue
                    conn.execute(
                        """
                        INSERT INTO closed_months (
                            store_id, month, closed_at, opening_qty, opening_val,
                            purchase_val, sales_val, closing_qty, closing_val,
                            prev_openings_json, transactions_json
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            sid,
                            str(cm.get("month") or ""),
                            str(cm.get("closedAt") or ts),
                            to_float(cm.get("openingQty")),
                            to_float(cm.get("openingVal")),
                            to_float(cm.get("purchaseVal")),
                            to_float(cm.get("salesVal")),
                            to_float(cm.get("closingQty")),
                            to_float(cm.get("closingVal")),
                            json.dumps(cm.get("prevOpenings") or []),
                            json.dumps(cm.get("transactions") or []),
                        ),
                    )

        conn.execute(
            """
            INSERT INTO meta (key, value) VALUES ('active_store', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (active_store,),
        )
        conn.execute(
            """
            INSERT INTO meta (key, value) VALUES ('updated_at', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (ts,),
        )
        conn.commit()

    return {"ok": True, "updatedAt": ts}


def update_active_store(store_id: str) -> dict:
    if store_id not in STORE_IDS:
        raise ValueError("Invalid store id.")
    ts = now_iso()
    with DB_LOCK, get_conn() as conn:
        conn.execute(
            """
            INSERT INTO meta (key, value) VALUES ('active_store', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (store_id,),
        )
        conn.execute(
            """
            INSERT INTO meta (key, value) VALUES ('updated_at', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            (ts,),
        )
        conn.commit()
    return {"ok": True, "activeStore": store_id, "updatedAt": ts}


def health_stats() -> dict:
    with DB_LOCK, get_conn() as conn:
        return {
            "ok": True,
            "dbPath": str(DB_PATH.relative_to(BASE_DIR)),
            "stores": conn.execute("SELECT COUNT(*) FROM stores").fetchone()[0],
            "items": conn.execute("SELECT COUNT(*) FROM items").fetchone()[0],
            "transactions": conn.execute(
                "SELECT COUNT(*) FROM transactions"
            ).fetchone()[0],
            "closedMonths": conn.execute(
                "SELECT COUNT(*) FROM closed_months"
            ).fetchone()[0],
        }


class RationHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def log_message(self, format, *args):
        print(f"[{self.log_date_time_string()}] {format % args}")

    def send_json(self, status: int, data: dict, extra_headers: dict | None = None):
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            raise ValueError("Empty request body.")
        if length > MAX_BODY_BYTES:
            raise ValueError("Request body too large.")
        body = self.rfile.read(length)
        return json.loads(body.decode("utf-8"))

    def is_blocked_static(self, path: str) -> bool:
        norm = path.lstrip("/").lower()
        return (
            norm.startswith("data/")
            or norm == "data"
            or norm.endswith(".py")
            or norm.endswith(".db")
            or norm.endswith(".db-wal")
            or norm.endswith(".db-shm")
            or norm.startswith(".")
        )

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            return self.send_json(HTTPStatus.OK, health_stats())
        if path == "/api/data":
            return self.send_json(HTTPStatus.OK, read_all_data())
        if path == "/api/backup":
            data = read_all_data()
            return self.send_json(
                HTTPStatus.OK,
                data,
                {
                    "Content-Disposition": 'attachment; filename="ration-shops-backup.json"'
                },
            )
        if path.startswith("/api/"):
            return self.send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})
        if self.is_blocked_static(path):
            return self.send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden"})

        return super().do_GET()

    def do_PUT(self):
        parsed = urlparse(self.path)
        if parsed.path != "/api/data":
            return self.send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})
        try:
            payload = self.read_json_body()
            result = write_all_data(payload)
            return self.send_json(HTTPStatus.OK, result)
        except (ValueError, json.JSONDecodeError) as exc:
            return self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except sqlite3.Error as exc:
            return self.send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"Database error: {exc}"}
            )

    def do_PATCH(self):
        parsed = urlparse(self.path)
        if parsed.path != "/api/active-store":
            return self.send_json(HTTPStatus.NOT_FOUND, {"error": "Endpoint not found"})
        try:
            payload = self.read_json_body()
            result = update_active_store(str(payload.get("activeStore", "")))
            return self.send_json(HTTPStatus.OK, result)
        except (ValueError, json.JSONDecodeError) as exc:
            return self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except sqlite3.Error as exc:
            return self.send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR, {"error": f"Database error: {exc}"}
            )

    def end_headers(self):
        # Ensure HTML/JS/CSS always revalidate cleanly during active edits
        if not self.path.startswith("/api/"):
            ctype = mimetypes.guess_type(urlparse(self.path).path)[0] or ""
            if ctype.startswith("text/") or "javascript" in ctype or self.path == "/":
                self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def get_lan_ip() -> str:
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def main():
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), RationHandler)
    lan_ip = get_lan_ip()
    print(f"Ration Store server running:")
    print(f"  This Mac: http://127.0.0.1:{PORT}/")
    print(f"  Network (same Wi-Fi): http://{lan_ip}:{PORT}/")
    print(f"SQLite database: {DB_PATH}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
        server.server_close()


if __name__ == "__main__":
    main()

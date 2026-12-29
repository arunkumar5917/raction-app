"use strict";
/**
 * Local HTTP + SQLite backend for the Ration Store desktop app.
 *
 * It mirrors the endpoints and database schema of server.py so the desktop app
 * is fully self-contained (no Python installation required) and its database
 * can be opened with any SQLite tool.
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const STORES = [
  { id: "dhasambail", name: "Dhasambail" },
  { id: "kothalam", name: "Kothalam" },
  { id: "murukalnatham", name: "Murukalnatham" },
  { id: "gundankadu", name: "Gundankadu" },
  { id: "chinnavartampatti", name: "Chinnavartampatti" },
];
const STORE_IDS = new Set(STORES.map((store) => store.id));
const DEFAULT_ITEMS = [
  { name: "suger", unit: "kg", rate: 25, opening: 0, low: 10 },
  { name: "TD", unit: "kg", rate: 30, opening: 0, low: 10 },
  { name: "P oil", unit: "litre", rate: 25, opening: 0, low: 10 },
  { name: "Rice", unit: "kg", rate: 0, opening: 0, low: 10 },
  { name: "AAY Rice", unit: "kg", rate: 0, opening: 0, low: 10 },
  { name: "Weet", unit: "kg", rate: 0, opening: 0, low: 10 },
  { name: "Raagi", unit: "kg", rate: 0, opening: 0, low: 10 },
  { name: "AAY Suger", unit: "kg", rate: 13.5, opening: 0, low: 10 },
  { name: "KO", unit: "litre", rate: 15.6, opening: 0, low: 10 },
];
const MONTH_RE = /^\d{4}-\d{2}$/;
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function nowIso() {
  return new Date().toISOString();
}

function toFloat(value, fallback = 0) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function makeUid() {
  return crypto.randomBytes(7).toString("hex");
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 15000;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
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
  `);

  const month = currentMonth();
  const insertStore = db.prepare(
    "INSERT OR IGNORE INTO stores (id, name, sort_order, active_month) VALUES (?, ?, ?, ?)",
  );
  const countItems = db.prepare("SELECT COUNT(*) AS count FROM items WHERE store_id = ?");
  const insertItem = db.prepare(`
    INSERT INTO items (id, store_id, name, unit, rate, opening, opening_val, low, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec("BEGIN IMMEDIATE");
  try {
    STORES.forEach((store, index) => {
      insertStore.run(store.id, store.name, index, month);
      const count = countItems.get(store.id).count;
      if (count === 0) {
        DEFAULT_ITEMS.forEach((item, itemIndex) => {
          insertItem.run(
            makeUid(),
            store.id,
            item.name,
            item.unit,
            item.rate,
            item.opening,
            item.opening * item.rate,
            item.low,
            itemIndex,
          );
        });
      }
    });
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('active_store', ?)").run(STORES[0].id);
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1')").run();
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('updated_at', ?)").run(nowIso());
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }
  return db;
}

function readAllData(db) {
  const metaRows = db.prepare("SELECT key, value FROM meta").all();
  const meta = Object.fromEntries(metaRows.map((row) => [row.key, row.value]));
  let activeStore = meta.active_store || STORES[0].id;
  if (!STORE_IDS.has(activeStore)) activeStore = STORES[0].id;

  const stores = {};
  const storeRows = db.prepare("SELECT id, name, active_month FROM stores ORDER BY sort_order ASC").all();
  for (const store of storeRows) {
    const sid = store.id;
    const itemRows = db
      .prepare(
        `SELECT id, name, unit, rate, opening, opening_val, low
         FROM items WHERE store_id = ? ORDER BY sort_order ASC, rowid ASC`,
      )
      .all(sid);
    const items = itemRows.map((row) => {
      const item = {
        id: row.id,
        name: row.name,
        unit: row.unit,
        rate: row.rate,
        opening: row.opening,
        low: row.low,
      };
      if (row.opening_val !== null && row.opening_val !== undefined) item.openingVal = row.opening_val;
      return item;
    });

    const txRows = db
      .prepare(
        `SELECT id, type, item_id, item_name, unit, party, qty, rate, total, date, ref
         FROM transactions WHERE store_id = ? ORDER BY date ASC, rowid ASC`,
      )
      .all(sid);
    const transactions = txRows.map((row) => ({
      id: row.id,
      type: row.type,
      itemId: row.item_id,
      itemName: row.item_name,
      unit: row.unit,
      party: row.party,
      qty: row.qty,
      rate: row.rate,
      total: row.total,
      date: row.date,
      ref: row.ref,
    }));

    const cmRows = db
      .prepare(
        `SELECT month, closed_at, opening_qty, opening_val, purchase_val, sales_val,
                closing_qty, closing_val, prev_openings_json, transactions_json
         FROM closed_months WHERE store_id = ? ORDER BY id DESC`,
      )
      .all(sid);
    const closedMonths = cmRows.map((row) => {
      let prevOpenings = [];
      let closedTransactions = [];
      try {
        prevOpenings = JSON.parse(row.prev_openings_json);
      } catch {}
      try {
        closedTransactions = JSON.parse(row.transactions_json);
      } catch {}
      return {
        month: row.month,
        closedAt: row.closed_at,
        openingQty: row.opening_qty,
        openingVal: row.opening_val,
        purchaseVal: row.purchase_val,
        salesVal: row.sales_val,
        closingQty: row.closing_qty,
        closingVal: row.closing_val,
        prevOpenings,
        transactions: closedTransactions,
      };
    });

    stores[sid] = {
      items,
      transactions,
      month: store.active_month || currentMonth(),
      closedMonths,
    };
  }

  return { stores, activeStore, updatedAt: meta.updated_at || nowIso() };
}

function writeAllData(db, payload) {
  if (!isPlainObject(payload) || !isPlainObject(payload.stores)) {
    throw new HttpError(400, "Payload must include a 'stores' object.");
  }
  const incomingStores = payload.stores;
  let activeStore = String(payload.activeStore ?? STORES[0].id);
  if (!STORE_IDS.has(activeStore)) activeStore = STORES[0].id;
  const timestamp = nowIso();

  const upsertStore = db.prepare(`
    INSERT INTO stores (id, name, sort_order, active_month) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name, sort_order = excluded.sort_order, active_month = excluded.active_month
  `);
  const deleteItems = db.prepare("DELETE FROM items WHERE store_id = ?");
  const insertItem = db.prepare(`
    INSERT INTO items (id, store_id, name, unit, rate, opening, opening_val, low, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const deleteTransactions = db.prepare("DELETE FROM transactions WHERE store_id = ?");
  const insertTransaction = db.prepare(`
    INSERT INTO transactions (id, store_id, type, item_id, item_name, unit, party, qty, rate, total, date, ref)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const deleteClosed = db.prepare("DELETE FROM closed_months WHERE store_id = ?");
  const insertClosed = db.prepare(`
    INSERT INTO closed_months (
      store_id, month, closed_at, opening_qty, opening_val, purchase_val,
      sales_val, closing_qty, closing_val, prev_openings_json, transactions_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec("BEGIN IMMEDIATE");
  try {
    STORES.forEach((store, index) => {
      const sid = store.id;
      const sdb = incomingStores[sid];
      if (!isPlainObject(sdb)) return;

      let month = String(sdb.month || currentMonth());
      if (!MONTH_RE.test(month)) month = currentMonth();
      upsertStore.run(sid, store.name, index, month);

      if (Array.isArray(sdb.items)) {
        deleteItems.run(sid);
        const seen = new Set();
        sdb.items.forEach((rawItem, itemIndex) => {
          if (!isPlainObject(rawItem)) return;
          const name = String(rawItem.name ?? "").trim();
          if (!name) return;
          let id = String(rawItem.id || makeUid());
          if (seen.has(id)) id = makeUid();
          seen.add(id);
          const rawOpeningVal = rawItem.openingVal;
          const openingVal =
            rawOpeningVal !== undefined && rawOpeningVal !== null && rawOpeningVal !== ""
              ? toFloat(rawOpeningVal)
              : null;
          insertItem.run(
            id,
            sid,
            name,
            String(rawItem.unit || "kg"),
            Math.max(0, toFloat(rawItem.rate)),
            Math.max(0, toFloat(rawItem.opening)),
            openingVal,
            Math.max(0, toFloat(rawItem.low, 10)),
            itemIndex,
          );
        });
      }

      if (Array.isArray(sdb.transactions)) {
        deleteTransactions.run(sid);
        const seen = new Set();
        sdb.transactions.forEach((rawTx) => {
          if (!isPlainObject(rawTx)) return;
          const type = String(rawTx.type ?? "").toUpperCase();
          if (type !== "IN" && type !== "OUT") return;
          let id = String(rawTx.id || makeUid());
          if (seen.has(id)) id = makeUid();
          seen.add(id);
          const qty = toFloat(rawTx.qty);
          const rate = Math.max(0, toFloat(rawTx.rate));
          const total = toFloat(rawTx.total, qty * rate);
          insertTransaction.run(
            id,
            sid,
            type,
            String(rawTx.itemId || ""),
            String(rawTx.itemName || ""),
            String(rawTx.unit || "kg"),
            String(rawTx.party || ""),
            qty,
            rate,
            total,
            String(rawTx.date || ""),
            String(rawTx.ref || ""),
          );
        });
      }

      if (Array.isArray(sdb.closedMonths)) {
        deleteClosed.run(sid);
        // Store oldest first so ORDER BY id DESC returns newest first.
        [...sdb.closedMonths].reverse().forEach((rawMonth) => {
          if (!isPlainObject(rawMonth)) return;
          insertClosed.run(
            sid,
            String(rawMonth.month || ""),
            String(rawMonth.closedAt || timestamp),
            toFloat(rawMonth.openingQty),
            toFloat(rawMonth.openingVal),
            toFloat(rawMonth.purchaseVal),
            toFloat(rawMonth.salesVal),
            toFloat(rawMonth.closingQty),
            toFloat(rawMonth.closingVal),
            JSON.stringify(Array.isArray(rawMonth.prevOpenings) ? rawMonth.prevOpenings : []),
            JSON.stringify(Array.isArray(rawMonth.transactions) ? rawMonth.transactions : []),
          );
        });
      }
    });

    db.prepare(
      "INSERT INTO meta (key, value) VALUES ('active_store', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(activeStore);
    db.prepare(
      "INSERT INTO meta (key, value) VALUES ('updated_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(timestamp);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  }
  return { ok: true, updatedAt: timestamp };
}

function updateActiveStore(db, storeId) {
  if (!STORE_IDS.has(storeId)) throw new HttpError(400, "Invalid store id.");
  const timestamp = nowIso();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "INSERT INTO meta (key, value) VALUES ('active_store', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(storeId);
    db.prepare(
      "INSERT INTO meta (key, value) VALUES ('updated_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(timestamp);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  }
  return { ok: true, activeStore: storeId, updatedAt: timestamp };
}

function healthStats(db, dbPath, version) {
  return {
    ok: true,
    dbPath,
    version,
    stores: db.prepare("SELECT COUNT(*) AS count FROM stores").get().count,
    items: db.prepare("SELECT COUNT(*) AS count FROM items").get().count,
    transactions: db.prepare("SELECT COUNT(*) AS count FROM transactions").get().count,
    closedMonths: db.prepare("SELECT COUNT(*) AS count FROM closed_months").get().count,
  };
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, "Request body too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) {
        reject(new HttpError(400, "Empty request body."));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "Invalid JSON body."));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(req, res, pathname, webRoot) {
  let relativePath;
  try {
    relativePath = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad request");
    return;
  }
  if (relativePath === "/" || relativePath === "") relativePath = "/index.html";
  if (relativePath.includes("\0") || relativePath.split("/").includes("..")) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  const normalized = path.posix.normalize(relativePath);
  const extension = path.extname(normalized).toLowerCase();
  const mime = MIME_TYPES[extension];
  const lowered = normalized.toLowerCase();
  if (
    !mime ||
    lowered.startsWith("/data") ||
    lowered.startsWith("/android") ||
    lowered.startsWith("/desktop") ||
    lowered.startsWith("/scripts") ||
    lowered.startsWith("/.") ||
    lowered.includes("/.")
  ) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  const filePath = path.resolve(webRoot, "." + normalized);
  const rootPrefix = path.resolve(webRoot) + path.sep;
  if (!filePath.startsWith(rootPrefix)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }
  res.writeHead(200, {
    "Content-Type": mime,
    "Content-Length": stat.size,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath)
    .on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    })
    .pipe(res);
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

/**
 * Starts the desktop backend server.
 * @param {{webRoot: string, dataDir: string, port?: number, host?: string, version?: string}} options
 */
async function startServer(options) {
  const webRoot = options.webRoot;
  const dataDir = options.dataDir;
  const host = options.host || "127.0.0.1";
  const preferredPort = Number.isInteger(options.port) ? options.port : 8000;
  const version = options.version || "1.0.0";
  const dbPath = path.join(dataDir, "ration_store.db");
  const db = openDatabase(dbPath);

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = url.pathname;
      const method = req.method || "GET";

      if (pathname === "/api/health" && method === "GET") {
        return sendJson(res, 200, healthStats(db, dbPath, version));
      }
      if (pathname === "/api/data" && method === "GET") {
        return sendJson(res, 200, readAllData(db));
      }
      if (pathname === "/api/data" && method === "PUT") {
        const payload = await readJsonBody(req);
        return sendJson(res, 200, writeAllData(db, payload));
      }
      if (pathname === "/api/active-store" && method === "PATCH") {
        const payload = await readJsonBody(req);
        return sendJson(res, 200, updateActiveStore(db, String(payload?.activeStore ?? "")));
      }
      if (pathname === "/api/backup" && method === "GET") {
        return sendJson(res, 200, readAllData(db), {
          "Content-Disposition": 'attachment; filename="ration-shops-backup.json"',
        });
      }
      if (pathname.startsWith("/api/")) {
        if (!["GET", "PUT", "PATCH", "POST", "DELETE"].includes(method)) {
          return sendJson(res, 405, { error: "Method not allowed" });
        }
        return sendJson(res, 404, { error: "Endpoint not found" });
      }
      if (method !== "GET" && method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD" });
        res.end("Method not allowed");
        return;
      }
      return serveStatic(req, res, pathname, webRoot);
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof HttpError) {
        return sendJson(res, error.status, { error: error.message });
      }
      console.error("Desktop backend error:", error);
      return sendJson(res, 500, { error: "Internal server error" });
    }
  };

  const server = http.createServer((req, res) => {
    handler(req, res).catch((error) => {
      console.error("Unhandled request error:", error);
      if (!res.headersSent) sendJson(res, 500, { error: "Internal server error" });
      else res.end();
    });
  });

  let port = null;
  let lastError = null;
  for (let candidate = preferredPort; candidate < preferredPort + 20; candidate += 1) {
    try {
      await listen(server, candidate, host);
      port = server.address().port;
      break;
    } catch (error) {
      lastError = error;
      if (error.code !== "EADDRINUSE") break;
    }
  }
  if (port === null && (!lastError || lastError.code === "EADDRINUSE")) {
    await listen(server, 0, host);
    port = server.address().port;
  }
  if (port === null) {
    db.close();
    throw lastError || new Error("Could not start the local server.");
  }

  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  return {
    port,
    host,
    dbPath,
    url: `http://${displayHost}:${port}/`,
    close() {
      try {
        server.close();
      } catch {}
      try {
        db.close();
      } catch {}
    },
  };
}

module.exports = { startServer, openDatabase, readAllData, writeAllData, updateActiveStore, healthStats };

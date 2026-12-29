#!/usr/bin/env node
/**
 * End-to-end smoke test for the shared web UI + desktop backend, driven through
 * headless Google Chrome over the DevTools protocol. No test framework needed.
 *
 * Usage: node tests/e2e-web.mjs
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { startServer } = require("../desktop/server.js");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const chromePath =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const outputDir = path.join(root, ".build", "test-output");
mkdirSync(outputDir, { recursive: true });

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
  console.log(`  ✓ ${message}`);
}

class CDP {
  constructor(url) {
    this.nextId = 1;
    this.pending = new Map();
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.resolve(message.result);
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    this.ws.close();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  if (!existsSync(chromePath)) throw new Error(`Chrome not found at ${chromePath}`);
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "ration-e2e-"));
  const profileDir = mkdtempSync(path.join(os.tmpdir(), "ration-chrome-"));
  const server = await startServer({ webRoot: root, dataDir, port: 0 });
  const debugPort = 9333 + Math.floor(Math.random() * 300);
  const chrome = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let cdp;
  try {
    let targets = null;
    for (let i = 0; i < 80; i += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        const list = await response.json();
        targets = list.filter((target) => target.type === "page");
        if (targets.length) break;
      } catch {}
      await sleep(250);
    }
    if (!targets?.length) throw new Error("Chrome DevTools endpoint did not start.");
    cdp = new CDP(targets[0].webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1366,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const evaluate = async (expression, options = {}) => {
      const result = await cdp.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
        ...options,
      });
      if (result.exceptionDetails) {
        throw new Error(
          `JS error: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`,
        );
      }
      return result.result.value;
    };
    const waitFor = async (expression, timeout = 8000) => {
      const started = Date.now();
      while (Date.now() - started < timeout) {
        if (await evaluate(expression)) return;
        await sleep(100);
      }
      throw new Error(`Timed out waiting for: ${expression}`);
    };
    const screenshot = async (name) => {
      const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(path.join(outputDir, name), Buffer.from(shot.data, "base64"));
    };
    const navigate = async (url) => {
      await cdp.send("Page.navigate", { url });
      await waitFor(`document.readyState === 'complete'`);
      await sleep(300);
    };

    console.log("Desktop/web UI checks against the local SQLite backend");
    await navigate(server.url);
    await waitFor(`document.getElementById('dbStatus').textContent.includes('DB Connected')`);
    assert(
      (await evaluate(`document.getElementById('dbStatus').textContent`)).includes("DB Connected"),
      "status shows DB Connected",
    );
    assert(
      (await evaluate(`document.querySelectorAll('#storeGrid .store-card').length`)) === 5,
      "5 store cards render",
    );
    assert(
      (await evaluate(`Object.keys(appData.stores).length`)) === 5,
      "5 stores are present in app state",
    );
    assert(
      (await evaluate(`typeof window.RationAndroid`)) === "undefined",
      "native bridge is absent in desktop/browser mode",
    );

    // Switch to store 2
    await evaluate(`selectStore('kothalam')`);
    await waitFor(`appData.activeStore === 'kothalam'`);
    assert(
      (await evaluate(`document.getElementById('activeStoreBadge').textContent`)) === "Kothalam",
      "store switch updates the dashboard badge",
    );
    assert(
      (await evaluate(`fetch('/api/data').then(r => r.json()).then(d => d.activeStore)`)) === "kothalam",
      "active store PATCH is persisted in SQLite",
    );

    // Stock IN for suger (10 kg @ 25)
    await evaluate(`show('stockin')`);
    await evaluate(`(() => {
      const tr = document.querySelector('#bulkInTable tr[data-id]');
      const chk = tr.querySelector('.bulk-chk');
      chk.checked = true; chk.onchange();
      const q = tr.querySelector('.bulk-qty'); q.value = '10'; q.oninput();
      const r = tr.querySelector('.bulk-rate'); r.value = '25'; r.oninput();
    })()`);
    assert(
      (await evaluate(`document.getElementById('bulkGrandTotal').textContent`)) === "₹250.00",
      "bulk Stock IN total calculates live (₹250.00)",
    );
    await evaluate(`document.getElementById('bulkInSave').click()`);
    await waitFor(`appData.stores.kothalam.transactions.length === 1`);
    assert(
      (await evaluate(`appData.stores.kothalam.transactions[0].type`)) === "IN" &&
        (await evaluate(`appData.stores.kothalam.transactions[0].qty`)) === 10,
      "Stock IN transaction is saved",
    );

    // Stock OUT for suger (3 kg @ 30) with beneficiary
    await evaluate(`show('stockout')`);
    await evaluate(`(() => {
      document.getElementById('bulkOutParty').value = 'Test Beneficiary';
      const tr = document.querySelector('#bulkOutTable tr[data-id]');
      const chk = tr.querySelector('.bulk-chk');
      chk.checked = true; chk.onchange();
      const q = tr.querySelector('.bulk-qty'); q.value = '3'; q.oninput();
      const r = tr.querySelector('.bulk-rate'); r.value = '30'; r.oninput();
    })()`);
    assert(
      (await evaluate(`document.getElementById('bulkOutGrandTotal').textContent`)) === "₹90.00",
      "bulk Stock OUT total calculates live (₹90.00)",
    );
    await evaluate(`document.getElementById('bulkOutSave').click()`);
    await waitFor(`appData.stores.kothalam.transactions.length === 2`);
    const stockAfter = await evaluate(`(() => {
      const it = appData.stores.kothalam.items.find(i => i.name === 'suger');
      return stock(it.id);
    })()`);
    assert(stockAfter === 7, "stock balance is 10 − 3 = 7");

    // Over-issue prevention
    await evaluate(`show('stockout')`);
    await evaluate(`(() => {
      document.getElementById('bulkOutParty').value = 'Too Much';
      const tr = document.querySelector('#bulkOutTable tr[data-id]');
      const chk = tr.querySelector('.bulk-chk');
      chk.checked = true; chk.onchange();
      const q = tr.querySelector('.bulk-qty'); q.value = '999'; q.oninput();
    })()`);
    assert(
      (await evaluate(`document.querySelector('#bulkOutTable tr[data-id]').classList.contains('over-stock')`)) === true,
      "issuing more than available is flagged in red",
    );
    await evaluate(`document.getElementById('bulkOutSave').click()`);
    await sleep(200);
    assert(
      (await evaluate(`appData.stores.kothalam.transactions.length`)) === 2,
      "over-issue is blocked by validation",
    );
    await evaluate(`clearBulk('OUT')`);

    // Reports
    await evaluate(`show('reports')`);
    await sleep(150);
    assert(
      (await evaluate(`document.querySelectorAll('#reportTable tr').length`)) === 2,
      "report lists both transactions",
    );
    assert(
      (await evaluate(`document.querySelectorAll('#valueTable tr').length`)) === 9,
      "item-wise valuation lists all 9 default items",
    );
    const reportSummary = await evaluate(`document.getElementById('reportSummary').textContent`);
    assert(
      reportSummary.includes("₹250.00") && reportSummary.includes("₹90.00"),
      "report summary shows purchase value ₹250.00 and sales value ₹90.00",
    );
    await evaluate(`show('dashboard')`);
    await sleep(150);
    await screenshot("desktop-dashboard.png");

    // Persistence: reload the window and confirm SQLite state survives
    await navigate(server.url);
    await waitFor(`document.getElementById('dbStatus').textContent.includes('DB Connected')`);
    assert(
      (await evaluate(`appData.stores.kothalam.transactions.length`)) === 2 &&
        (await evaluate(`appData.activeStore`)) === "kothalam",
      "transactions and active store survive a full reload",
    );
    const dbTransactions = await evaluate(
      `fetch('/api/health').then(r => r.json()).then(h => h.transactions)`,
    );
    assert(dbTransactions === 2, "SQLite backend health reports 2 stored transactions");

    // Mobile layout screenshot
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await sleep(300);
    const overflow = await evaluate(`({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    })`);
    assert(
      overflow.scrollWidth <= overflow.innerWidth + 1,
      `mobile layout has no horizontal page overflow (${overflow.scrollWidth} <= ${overflow.innerWidth})`,
    );
    await screenshot("mobile-dashboard.png");
    await evaluate(`show('stockin')`);
    await sleep(200);
    await screenshot("mobile-stockin.png");
    await evaluate(`show('reports')`);
    await sleep(200);
    await screenshot("mobile-reports.png");

    console.log("\nAndroid native-shell JS checks (file:// + mocked bridge)");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    const fileUrl = `file://${path.join(root, "index.html")}?native-test=1`;
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        window.__nativeCalls = [];
        window.RationAndroid = {
          exportText(name, mime, text) { window.__nativeCalls.push({ type: 'export', name, mime, text }); },
          printPage() { window.__nativeCalls.push({ type: 'print' }); }
        };
      `,
    });
    await navigate(fileUrl);
    await waitFor(`document.getElementById('dbStatus').textContent.includes('On-device')`);
    assert(
      (await evaluate(`document.getElementById('dbStatus').textContent`)) === "● On-device",
      "Android mode shows On-device status",
    );
    assert(
      (await evaluate(`document.getElementById('footerSync').textContent.includes('On-device storage')`)) === true,
      "footer explains on-device storage",
    );

    // Local-only state is isolated from the SQLite data
    await evaluate(`selectStore('dhasambail')`);
    await evaluate(`show('stockin')`);
    await evaluate(`(() => {
      const tr = document.querySelector('#bulkInTable tr[data-id]');
      const chk = tr.querySelector('.bulk-chk'); chk.checked = true; chk.onchange();
      const q = tr.querySelector('.bulk-qty'); q.value = '4'; q.oninput();
      const r = tr.querySelector('.bulk-rate'); r.value = '25'; r.oninput();
    })()`);
    await evaluate(`document.getElementById('bulkInSave').click()`);
    await waitFor(`appData.stores.dhasambail.transactions.length === 1`);
    assert(
      (await evaluate(`Object.keys(JSON.parse(localStorage.getItem('rationShopStores_v1')).stores.dhasambail).length > 0`)) === true,
      "localStorage persists Android data",
    );

    // Export backup via native bridge
    await evaluate(`document.getElementById('backupBtn').click()`);
    await waitFor(`window.__nativeCalls.some(c => c.type === 'export')`);
    const exportCall = await evaluate(`window.__nativeCalls.find(c => c.type === 'export')`);
    assert(
      exportCall.name === "ration-shops-backup.json" &&
        exportCall.mime === "application/json" &&
        JSON.parse(exportCall.text).stores.dhasambail.transactions.length === 1,
      "Export Backup sends valid JSON to the Android save bridge",
    );

    // CSV export via native bridge
    await evaluate(`show('reports')`);
    await evaluate(`document.getElementById('exportCsv').click()`);
    await waitFor(`window.__nativeCalls.filter(c => c.type === 'export').length === 2`);
    const csvCall = await evaluate(`window.__nativeCalls.filter(c => c.type === 'export')[1]`);
    assert(
      csvCall.name === "dhasambail-ration-report.csv" &&
        csvCall.text.includes('"suger"') &&
        csvCall.text.includes('"IN"') &&
        csvCall.text.includes('"Store"'),
      "Export CSV sends a CSV file to the Android save bridge",
    );

    // Print via native bridge
    await evaluate(`document.getElementById('printReport').click()`);
    await waitFor(`window.__nativeCalls.some(c => c.type === 'print')`);
    assert(
      (await evaluate(`window.__nativeCalls.some(c => c.type === 'print')`)) === true,
      "Print button calls the Android print bridge",
    );

    // Hardware back handling
    await evaluate(`show('items')`);
    await evaluate(`document.getElementById('addItem').click()`);
    await waitFor(`!document.getElementById('itemModal').classList.contains('hidden')`);
    assert(
      (await evaluate(`window.rationHandleBack()`)) === true &&
        (await evaluate(`document.getElementById('itemModal').classList.contains('hidden')`)) === true,
      "back closes an open dialog first",
    );
    assert(
      (await evaluate(`window.rationHandleBack()`)) === true &&
        (await evaluate(`document.querySelector('.view.active').id`)) === "dashboard",
      "back returns to the dashboard from another tab",
    );
    assert(
      (await evaluate(`window.rationHandleBack()`)) === false,
      "back on the dashboard exits (returns false)",
    );
    await screenshot("mobile-native-dashboard.png");

    console.log("\nAll browser/desktop/Android-shell checks passed.");
  } finally {
    try {
      cdp?.close();
    } catch {}
    try {
      chrome.kill("SIGKILL");
    } catch {}
    await sleep(250);
    server.close();
    for (const dir of [dataDir, profileDir]) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
      } catch {}
    }
  }
}

main().catch((error) => {
  console.error("\nTEST FAILED:", error);
  process.exit(1);
});
